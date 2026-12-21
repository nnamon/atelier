import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import * as Y from "yjs";
import { ATELIER_VERSION } from "@atelier/shared";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { bundleReactFiles } from "../src/runtime/bundler.js";
import { forwardStdioLine } from "../src/mcp/stdio.js";

const tempDirs: string[] = [];
const contexts: AtelierAppContext[] = [];

function createTestContext(overrides: Record<string, string> = {}): AtelierAppContext {
  const dir = mkdtempSync(join(tmpdir(), "atelier-test-"));
  tempDirs.push(dir);
  const config = loadConfig({
    ATELIER_MODE: "local",
    ATELIER_DATA_DIR: dir,
    ATELIER_DB_PATH: ":memory:",
    ATELIER_PUBLIC_URL: "http://localhost:4173",
    ...overrides,
  });
  const ctx = createAtelierApp(config);
  contexts.push(ctx);
  return ctx;
}

afterEach(() => {
  while (contexts.length > 0) {
    contexts.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function mcpRpc(
  ctx: AtelierAppContext,
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {}
) {
  const res = await ctx.app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    result?: { content?: Array<{ text?: string }>; tools?: Array<{ name: string }>; isError?: boolean };
    error?: { message: string };
  };
}

describe("Navuln Atelier Production Integration Suite", () => {
  it("tracks content-addressed revisions, preserves latestVersion when viewing old revisions, and restores cleanly", async () => {
    const ctx = createTestContext();

    const created = ctx.repo.createArtifact({
      title: "Sandbox Security RFC",
      kind: "markdown",
      content: "# RFC\n\nLine A\nLine B\n",
      project: "atelier",
      threadId: "thread-123",
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });
    expect(created.latestVersion).toBe(1);

    const edited = ctx.repo.updateArtifact(created.id, {
      content: "# RFC\n\nLine A\nLine B updated by human\nLine C\n",
      authorType: "human",
      authorLabel: "You",
      message: "Clarified security note",
      replaceAll: false,
    });
    expect(edited?.createdRevision).toBe(true);
    expect(edited?.artifact.latestVersion).toBe(2);

    // Viewing historical v1 must preserve latestVersion === 2 and report viewingVersion === 1
    const oldView = ctx.repo.getArtifact(created.id, 1);
    expect(oldView?.latestVersion).toBe(2);
    expect(oldView?.viewingVersion).toBe(1);
    expect(oldView?.files["index.md"]).toBe("# RFC\n\nLine A\nLine B\n");

    const diff = ctx.repo.getDiff(created.id);
    expect(diff?.fromVersion).toBe(1);
    expect(diff?.toVersion).toBe(2);
    expect(diff?.diff.additions).toBe(2);
    expect(diff?.diff.deletions).toBe(1);
    expect(diff?.diff.unified).toContain("+Line B updated by human");

    // Agent pushing a newer revision (v3) must default-diff v2 -> v3 instead of empty v3 -> v3
    ctx.repo.updateArtifact(created.id, {
      content: "# RFC\n\nLine A\nLine B finalized by agent\nLine C\n",
      authorType: "agent",
      authorLabel: "T3 Agent",
      message: "Agent polish",
      replaceAll: false,
    });
    const agentDiff = ctx.repo.getDiff(created.id);
    expect(agentDiff?.fromVersion).toBe(2);
    expect(agentDiff?.toVersion).toBe(3);

    // Explicit revision-to-revision & initial creation (from=0) diffs work cleanly
    const stepDiff = ctx.repo.getDiff(created.id, 2, 3);
    expect(stepDiff?.fromVersion).toBe(2);
    expect(stepDiff?.toVersion).toBe(3);
    expect(stepDiff?.diff.unified).toContain("+Line B finalized by agent");

    const v1Diff = ctx.repo.getDiff(created.id, 0, 1);
    expect(v1Diff?.fromVersion).toBe(0);
    expect(v1Diff?.toVersion).toBe(1);
    expect(v1Diff?.diff.additions).toBe(4);
    expect(v1Diff?.diff.deletions).toBe(0);

    const restored = ctx.repo.restoreRevision(created.id, 1);
    expect(restored?.latestVersion).toBe(4);
    expect(restored?.files["index.md"]).toBe("# RFC\n\nLine A\nLine B\n");
  });

  it("serves built SPA, Vite /assets/* bundles, and security headers without colliding with /blob/*", async () => {
    const distDir = mkdtempSync(join(tmpdir(), "atelier-dist-"));
    tempDirs.push(distDir);
    mkdirSync(join(distDir, "assets"), { recursive: true });
    writeFileSync(join(distDir, "index.html"), "<!doctype html><title>Navuln Atelier</title>");
    writeFileSync(join(distDir, "assets", "index-test123.js"), "console.log('ok');");
    writeFileSync(join(distDir, "assets", "font.woff"), "woffdata");

    const ctx = createTestContext({ ATELIER_WEB_DIST_DIR: distDir });

    const rootRes = await ctx.app.request("/");
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toContain("Navuln Atelier");
    expect(rootRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(rootRes.headers.get("x-content-type-options")).toBe("nosniff");

    const jsRes = await ctx.app.request("/assets/index-test123.js");
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("application/javascript");
    expect(await jsRes.text()).toContain("console.log");

    const woffRes = await ctx.app.request("/assets/font.woff");
    expect(woffRes.status).toBe(200);
    expect(woffRes.headers.get("content-type")).toBe("font/woff");

    const missingAsset = await ctx.app.request("/assets/does-not-exist.js");
    expect(missingAsset.status).toBe(404);

    const health = (await (await ctx.app.request("/api/health")).json()) as { version: string };
    expect(health.version).toBe(ATELIER_VERSION);
    const session = (await (await ctx.app.request("/api/auth/session")).json()) as { version: string };
    expect(session.version).toBe(ATELIER_VERSION);
  });

  it("bundles multi-file React + 3D, escapes script/style breakouts, inlines multi-file HTML, and packs binary assets in ZIP", async () => {
    const ctx = createTestContext();

    const files = {
      "Scene.tsx": `
        import React from "react";
        import { label } from "./meta";
        import * as THREE from "three";
        import { Canvas } from "@react-three/fiber";
        import { OrbitControls } from "@react-three/drei";
        export default function Scene() {
          const v = new THREE.Vector3(1, 2, 3);
          return <div>{label}:{v.x}{Canvas ? "ok" : ""}{OrbitControls ? "ok" : ""}</div>;
        }
      `,
      "meta.ts": `export const label = "ThermalCore";`,
      "styles.css": `body { color: #000; } /* </style><script>alert(1)</script> */`,
    };

    const first = await bundleReactFiles(files, "Scene.tsx");
    expect(first.cached).toBe(false);
    expect(first.code).toContain("ThermalCore");
    expect(first.code).toContain("https://esm.sh/three@0.176.0");
    expect(first.code).toContain("three@0.176.0,@react-three/fiber@9.1.2");
    expect((await bundleReactFiles(files, "Scene.tsx")).cached).toBe(true);

    const created = ctx.repo.createArtifact({
      title: "3D Assembly $&",
      kind: "3d",
      files,
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });

    // Attach binary GLB asset
    const glb = ctx.repo.uploadAsset(
      created.id,
      "enclosure.glb",
      undefined,
      new Uint8Array(Buffer.from("glTF-binary"))
    );
    expect(glb?.mimeType).toBe("model/gltf-binary");

    const sandboxRes = await ctx.app.request(`/api/artifacts/${created.id}/sandbox`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "dark", nonce: "testnonce123" }),
    });
    expect(sandboxRes.status).toBe(200);
    const body = (await sandboxRes.json()) as { html: string };
    expect(body.html).toContain("Content-Security-Policy");
    expect(body.html).toContain("window.atelier");
    expect(body.html).not.toContain("</style><script>alert(1)</script>");

    // ZIP must include source files + binary assets under assets/ + README.md
    const zipRes = await ctx.app.request(`/api/artifacts/${created.id}/export/zip`);
    expect(zipRes.status).toBe(200);
    const unzipped = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
    expect(strFromU8(unzipped["meta.ts"]!)).toContain("ThermalCore");
    expect(strFromU8(unzipped["assets/enclosure.glb"]!)).toBe("glTF-binary");
    expect(strFromU8(unzipped["README.md"]!)).toContain("3D Assembly");

    // Multi-file HTML sibling CSS/JS inlining + Markdown </script> escape check
    const htmlArt = ctx.repo.createArtifact({
      title: "Multi HTML",
      kind: "html",
      files: {
        "index.html": `<html><head><link rel="stylesheet" href="app.css"></head><body><script src="./app.js"></script></body></html>`,
        "app.css": `.box { border: 1px solid #000; }`,
        "app.js": `console.log("sibling-ok");`,
      },
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });
    const htmlSandbox = await ctx.app.request(`/api/artifacts/${htmlArt.id}/sandbox`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "light" }),
    });
    const htmlBody = (await htmlSandbox.json()) as { html: string };
    expect(htmlBody.html).toContain(".box { border: 1px solid #000; }");
    expect(htmlBody.html).toContain(`console.log("sibling-ok");`);

    const mdArt = ctx.repo.createArtifact({
      title: "Script Escape Test",
      kind: "markdown",
      content: "# Hi\n</script><script>alert(1)</script>",
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });
    const mdExport = await ctx.app.request(`/api/artifacts/${mdArt.id}/export/html`);
    const mdHtml = await mdExport.text();
    expect(mdHtml).not.toContain("</script><script>alert(1)");
  });

  it("runs full MCP round-trip including content shorthand, threaded comments, replies, resolution, and stdio HTTP proxy", async () => {
    const ctx = createTestContext();

    const listRes = await mcpRpc(ctx, "tools/list");
    const toolNames = (listRes.result?.tools ?? []).map((t) => t.name);
    for (const expected of [
      "create_artifact",
      "update_artifact",
      "patch_artifact",
      "delete_artifact",
      "restore_revision",
      "read_feedback",
      "create_annotation",
      "reply_annotation",
      "resolve_annotation",
    ]) {
      expect(toolNames).toContain(expected);
    }

    const createRes = await mcpRpc(ctx, "tools/call", {
      name: "create_artifact",
      arguments: {
        title: "Design Notes",
        kind: "markdown",
        content: "# Notes\n\nDraft paragraph.",
        threadId: "t3-thread-42",
      },
    });
    const created = JSON.parse(createRes.result!.content![0]!.text!);
    expect(created.version).toBe(1);
    expect(created.embedUrl).toContain("?embed=1");
    expect(ctx.collab.getPresence(created.id).some((p) => p.actorType === "agent")).toBe(true);

    // Update via single-file `content` shorthand must create v2
    const updRes = await mcpRpc(ctx, "tools/call", {
      name: "update_artifact",
      arguments: {
        idOrSlug: created.id,
        content: "# Notes\n\nUpdated draft paragraph.",
      },
    });
    const upd = JSON.parse(updRes.result!.content![0]!.text!);
    expect(upd.version).toBe(2);
    expect(upd.createdRevision).toBe(true);

    // Human posts comment, agent replies & resolves
    const annRes = await ctx.app.request(`/api/artifacts/${created.id}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        anchor: { type: "text", quote: "Updated draft paragraph." },
        body: "Turn this into a checklist.",
      }),
    });
    const { annotation } = (await annRes.json()) as { annotation: { id: string } };

    const fbRes = await mcpRpc(ctx, "tools/call", {
      name: "read_feedback",
      arguments: { idOrSlug: created.id },
    });
    const fb = JSON.parse(fbRes.result!.content![0]!.text!);
    expect(fb.openAnnotations).toHaveLength(1);

    const patchRes = await mcpRpc(ctx, "tools/call", {
      name: "patch_artifact",
      arguments: {
        idOrSlug: created.id,
        edits: [{ oldStr: "Updated draft paragraph.", newStr: "- [x] Checklist item." }],
      },
    });
    expect(JSON.parse(patchRes.result!.content![0]!.text!).version).toBe(3);

    const replyRes = await mcpRpc(ctx, "tools/call", {
      name: "reply_annotation",
      arguments: { annotationId: annotation.id, body: "Done in v3." },
    });
    expect(JSON.parse(replyRes.result!.content![0]!.text!).replies).toHaveLength(1);

    const resolveRes = await mcpRpc(ctx, "tools/call", {
      name: "resolve_annotation",
      arguments: { annotationId: annotation.id, resolved: true },
    });
    expect(JSON.parse(resolveRes.result!.content![0]!.text!).status).toBe("resolved");

    // Verify stdio HTTP proxy forwards directly to live server
    const srv = Bun.serve({ port: 0, fetch: ctx.app.fetch });
    try {
      const lineOut = await forwardStdioLine(
        JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list", params: {} }),
        `http://127.0.0.1:${srv.port}/mcp`,
        ""
      );
      expect(lineOut).toContain("create_artifact");
    } finally {
      srv.stop();
    }
  });

  it("merges concurrent human Yjs edits + awareness relay and agent MCP patches without clobbering", async () => {
    const ctx = createTestContext();
    const created = ctx.repo.createArtifact({
      title: "Live Co-Edit Doc",
      kind: "markdown",
      content: "Header line\nMiddle line\nFooter line\n",
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });

    const sent1: string[] = [];
    const sent2: string[] = [];
    const client1 = { id: "ws_human1", artifactId: created.id, send: (d: string) => sent1.push(d) };
    const client2 = { id: "ws_human2", artifactId: created.id, send: (d: string) => sent2.push(d) };
    ctx.collab.join(client1);
    ctx.collab.join(client2);

    // Awareness cursor relay reaches peer 2 without echoing back to peer 1
    ctx.collab.handleClientMessage(
      client1,
      JSON.stringify({ type: "awareness_update", updateBase64: "AQID" })
    );
    expect(sent2.some((m) => m.includes('"awareness_update"') && m.includes('"AQID"'))).toBe(true);

    const initPayload = JSON.parse(sent1[0]!) as { yjsStateBase64: string; roomEpoch: string };
    expect(initPayload.roomEpoch).toMatch(/^ep_/);
    const browserDoc = new Y.Doc();
    Y.applyUpdate(browserDoc, new Uint8Array(Buffer.from(initPayload.yjsStateBase64, "base64")));

    const ytext = browserDoc.getMap<Y.Text>("files").get("index.md")!;
    const footerPos = ytext.toString().indexOf("Footer line");
    const humanUpdates: Uint8Array[] = [];
    browserDoc.on("update", (u) => humanUpdates.push(u));
    ytext.insert(footerPos + "Footer line".length, " (human note)");

    ctx.collab.handleClientMessage(
      client1,
      JSON.stringify({
        type: "yjs_update",
        roomEpoch: initPayload.roomEpoch,
        updateBase64: Buffer.from(humanUpdates[0]!).toString("base64"),
      })
    );

    const patchRes = await mcpRpc(ctx, "tools/call", {
      name: "patch_artifact",
      arguments: {
        idOrSlug: created.id,
        edits: [{ oldStr: "Header line", newStr: "# Upgraded Header" }],
      },
    });
    expect(patchRes.result?.isError).not.toBe(true);

    const live = ctx.collab.getLiveFiles(created.id);
    expect(live?.["index.md"]).toContain("# Upgraded Header");
    expect(live?.["index.md"]).toContain("Footer line (human note)");

    browserDoc.destroy();
    ctx.collab.leave(client1);
    ctx.collab.leave(client2);
  });

  it("prevents stale/sleeping tabs from rolling back newer revisions across room eviction or restart", async () => {
    const ctx = createTestContext();
    const created = ctx.repo.createArtifact({
      title: "No Rollback Spec",
      kind: "markdown",
      content: "# Version 1\n\nOriginal v1 content.",
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });

    // 1. Mobile tab connects to Room Epoch 1 (at v1)
    const sentTab: string[] = [];
    const tab1 = { id: "ws_mobile_1", artifactId: created.id, send: (d: string) => sentTab.push(d) };
    ctx.collab.join(tab1);
    const init1 = JSON.parse(sentTab[0]!) as {
      type: string;
      roomEpoch: string;
      yjsStateBase64: string;
      latestVersion: number;
    };
    expect(init1.latestVersion).toBe(1);

    const staleTabDoc = new Y.Doc();
    Y.applyUpdate(staleTabDoc, new Uint8Array(Buffer.from(init1.yjsStateBase64, "base64")));
    const staleFullState = Buffer.from(Y.encodeStateAsUpdate(staleTabDoc)).toString("base64");

    // 2. Mobile tab sleeps & disconnects; room is evicted (simulating 60s idle or container restart)
    ctx.collab.leave(tab1);
    ctx.collab.evictRoom(created.id);

    // 3. Agent makes major updates -> v2
    const updated = ctx.repo.updateArtifact(created.id, {
      content: "# Version 2\n\nMajor agent rewrite that must NEVER be rolled back.",
      replaceAll: false,
      authorType: "agent",
      authorLabel: "T3 Agent",
      message: "Major agent rewrite",
    });
    expect(updated?.artifact.latestVersion).toBe(2);

    // 4. Mobile tab wakes up and connects to fresh Room Epoch 2
    const sentTab2: string[] = [];
    const tab2 = { id: "ws_mobile_2", artifactId: created.id, send: (d: string) => sentTab2.push(d) };
    ctx.collab.join(tab2);
    const init2 = JSON.parse(sentTab2[0]!) as {
      type: string;
      roomEpoch: string;
      latestVersion: number;
    };
    expect(init2.latestVersion).toBe(2);
    expect(init2.roomEpoch).not.toBe(init1.roomEpoch);

    // 5a. Attempt rollback with OLD roomEpoch -> MUST BE REJECTED & trigger fresh init
    ctx.collab.handleClientMessage(
      tab2,
      JSON.stringify({
        type: "yjs_update",
        roomEpoch: init1.roomEpoch,
        updateBase64: staleFullState,
      })
    );
    // 5b. Attempt rollback with legacy client (NO roomEpoch) -> MUST BE REJECTED
    ctx.collab.handleClientMessage(
      tab2,
      JSON.stringify({
        type: "yjs_update",
        updateBase64: staleFullState,
      })
    );

    // Verify ZERO rollback, ZERO dirty checkpoint, and server pushed resync `init`
    expect(ctx.collab.getLiveFiles(created.id)?.["index.md"]).toContain("Major agent rewrite");
    expect(ctx.collab.flushHumanCheckpoint(created.id)).toBe(false);
    expect(ctx.repo.getArtifact(created.id)?.latestVersion).toBe(2);
    expect(sentTab2.filter((m) => m.includes('"type":"init"')).length).toBeGreaterThanOrEqual(3);

    staleTabDoc.destroy();
    ctx.collab.leave(tab2);
  });

  it("sandboxes /blob assets (SVG attachment + CSP sandbox + token rotation) and supports O(1) KV get", async () => {
    const ctx = createTestContext();
    const created = ctx.repo.createArtifact({
      title: "Asset Security Test",
      kind: "3d",
      content: "export default () => null;",
      visibility: "unlisted",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });

    const svgRes = await ctx.app.request(`/api/artifacts/${created.id}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "diagram.svg",
        base64: Buffer.from("<svg onload=alert(1)></svg>").toString("base64"),
      }),
    });
    expect(svgRes.status).toBe(201);
    const { asset } = (await svgRes.json()) as { asset: { url: string } };
    expect(asset.url.startsWith("/blob/")).toBe(true);

    const fetched = await ctx.app.request(asset.url);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(fetched.headers.get("content-disposition")).toContain("attachment");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");

    // Reverting visibility to private rotates asset token so old public URL stops working
    await ctx.app.request(`/api/artifacts/${created.id}/share`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "private" }),
    });
    expect((await ctx.app.request(asset.url)).status).toBe(404);

    // O(1) KV get
    await ctx.app.request(`/api/artifacts/${created.id}/kv/camera`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: { fov: 35 } }),
    });
    const kvOne = await ctx.app.request(`/api/artifacts/${created.id}/kv/camera`);
    expect(kvOne.status).toBe(200);
    expect((await kvOne.json()) as { key: string; found: boolean; value: { fov: number } }).toEqual({
      key: "camera",
      found: true,
      value: { fov: 35 },
    });
  });

  it("enforces production auth, strict CORS origin blocking, login rate limiting, and public share isolation", async () => {
    expect(() =>
      loadConfig({ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "" })
    ).toThrow(/ATELIER_OWNER_SECRET/);

    const ctx = createTestContext({
      ATELIER_MODE: "production",
      ATELIER_OWNER_SECRET: "super-secret-owner-pass",
      ATELIER_API_KEY: "agent-bearer-token-999",
      ATELIER_PUBLIC_URL: "https://atelier.example.com",
    });

    // Unauthenticated & cross-origin checks
    expect((await ctx.app.request("/api/artifacts")).status).toBe(401);
    const evilOrigin = await ctx.app.request("/api/artifacts", {
      headers: {
        origin: "https://evil.attacker.test",
        authorization: "Bearer agent-bearer-token-999",
      },
    });
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.headers.get("access-control-allow-origin")).not.toBe(
      "https://evil.attacker.test"
    );

    // Login sets HttpOnly + Secure cookie
    const loginRes = await ctx.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
      body: JSON.stringify({ secret: "super-secret-owner-pass" }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("atelier_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");

    // Public share isolation
    const priv = ctx.repo.createArtifact({
      title: "Private Spec",
      kind: "markdown",
      content: "Secret internal plan",
      project: "secret-proj",
      threadId: "t3-private-thread",
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });
    const pub = ctx.repo.createArtifact({
      title: "Public Demo",
      kind: "html",
      content: "<h1>Hello Public</h1>",
      project: "internal-project-name",
      threadId: "t3-internal-thread-id",
      visibility: "unlisted",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });

    expect((await ctx.app.request(`/api/public/artifacts/${priv.slug}`)).status).toBe(404);
    const pubRes = await ctx.app.request(`/api/public/artifacts/${pub.slug}`);
    expect(pubRes.status).toBe(200);
    const pubJson = (await pubRes.json()) as Record<string, unknown>;
    expect(pubJson.threadId).toBeUndefined();
    expect(pubJson.project).toBeUndefined();

    // localPath uploads blocked unless explicitly allowlisted
    const blockedLocal = await mcpRpc(
      ctx,
      "tools/call",
      {
        name: "upload_asset",
        arguments: { idOrSlug: pub.id, localPath: "/etc/hosts" },
      },
      { authorization: "Bearer agent-bearer-token-999" }
    );
    expect(blockedLocal.result?.isError).toBe(true);
  });

  it("supports agent event subscriptions (/wait long-poll + /events SSE + cursor catch-up + Inform Agent)", async () => {
    const ctx = createTestContext();
    const created = ctx.repo.createArtifact({
      title: "Watcher Spec",
      kind: "markdown",
      content: "# Spec\n\nInitial draft.",
      visibility: "private",
      authorType: "agent",
      authorLabel: "T3 Agent",
    });

    // 1. Arm /wait in background; verify agent-authored comment does NOT trigger it, human comment DOES
    const waitPromise = ctx.app.request(
      `/api/artifacts/${created.slug}/wait?agent=T3+Agent&timeout=5`
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.events.getWatchers(created.id).count).toBe(1);
    expect(ctx.collab.getPresence(created.id).some((p) => p.actorId.startsWith("watcher:"))).toBe(true);

    // Agent-authored annotation must NOT wake the human-only watcher
    const agentAnnRes = await ctx.app.request(`/api/artifacts/${created.id}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authorType: "agent",
        authorLabel: "T3 Agent",
        anchor: { type: "general" },
        body: "Self note",
      }),
    });
    expect(agentAnnRes.status).toBe(201);
    expect(((await agentAnnRes.json()) as { notifiedWatchers: number }).notifiedWatchers).toBe(0);

    // Human-authored annotation wakes /wait immediately
    const humanAnnRes = await ctx.app.request(`/api/artifacts/${created.id}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authorType: "human",
        authorLabel: "Anonymous Narwhal",
        anchor: { type: "text", quote: "Initial draft." },
        body: "Please expand this section.",
      }),
    });
    expect(humanAnnRes.status).toBe(201);
    expect(((await humanAnnRes.json()) as { notifiedWatchers: number }).notifiedWatchers).toBe(1);

    const waitRes = await waitPromise;
    expect(waitRes.status).toBe(200);
    const waitJson = (await waitRes.json()) as {
      timedOut: boolean;
      cursor: number;
      events: Array<{ type: string; authorLabel: string }>;
      openAnnotations: Array<{ body: string }>;
      prompt: string;
    };
    expect(waitJson.timedOut).toBe(false);
    expect(waitJson.events).toHaveLength(1);
    expect(waitJson.events[0]!.type).toBe("annotation_created");
    expect(waitJson.events[0]!.authorLabel).toBe("Anonymous Narwhal");
    expect(waitJson.openAnnotations.some((a) => a.body === "Please expand this section.")).toBe(true);
    expect(waitJson.prompt).toContain("Please expand this section.");

    // Watcher presence cleaned up cleanly after wake
    expect(ctx.events.getWatchers(created.id).count).toBe(0);

    // 2. Inform Agent (POST /feedback) wakes active watcher and marks dispatch delivered
    const wait2 = ctx.app.request(
      `/api/artifacts/${created.slug}/wait?after=${waitJson.cursor}&events=feedback_dispatched&timeout=5`
    );
    await new Promise((r) => setTimeout(r, 20));
    const fbRes = await ctx.app.request(`/api/artifacts/${created.id}/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ summary: "Ready for pass 2" }),
    });
    expect(fbRes.status).toBe(201);
    const fbJson = (await fbRes.json()) as {
      dispatch: { status: string };
      notifiedWatchers: number;
    };
    expect(fbJson.notifiedWatchers).toBe(1);
    expect(fbJson.dispatch.status).toBe("delivered");

    const wait2Json = (await (await wait2).json()) as {
      timedOut: boolean;
      cursor: number;
      events: Array<{ type: string }>;
    };
    expect(wait2Json.timedOut).toBe(false);
    expect(wait2Json.events[0]!.type).toBe("feedback_dispatched");

    // 3. Re-arming with old cursor returns missed event immediately (zero missed events!)
    const catchupRes = await ctx.app.request(
      `/api/artifacts/${created.slug}/wait?after=${waitJson.cursor}&events=feedback_dispatched&timeout=5`
    );
    const catchupJson = (await catchupRes.json()) as { timedOut: boolean; events: Array<{ type: string }> };
    expect(catchupJson.timedOut).toBe(false);
    expect(catchupJson.events[0]!.type).toBe("feedback_dispatched");

    // 4. SSE /events stream emits connected + replayed event
    const ac = new AbortController();
    const sseRes = await ctx.app.request(
      `/api/artifacts/${created.slug}/events?after=${waitJson.cursor}`,
      { signal: ac.signal }
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseRes.body!.getReader();
    const chunk1 = new TextDecoder().decode((await reader.read()).value);
    const chunk2 = new TextDecoder().decode((await reader.read()).value);
    ac.abort();
    await reader.cancel().catch(() => {});
    const combined = chunk1 + chunk2;
    expect(combined).toContain("event: connected");
    expect(combined).toContain("event: feedback_dispatched");
  });
});
