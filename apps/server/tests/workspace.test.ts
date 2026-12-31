import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import type { ArtifactEventType } from "../src/collab/events.js";
import { loadConfig } from "../src/config.js";
import { referencedProjectPaths } from "../src/db/references.js";
import { readable } from "./helpers.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "atelier-ws-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function boot(dir = tempDir(), overrides: Record<string, string> = {}): AtelierAppContext {
  return createAtelierApp(
    loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173", ...overrides })
  );
}

function context(overrides: Record<string, string> = {}): AtelierAppContext {
  const ctx = boot(tempDir(), overrides);
  cleanups.push(() => ctx.close());
  return ctx;
}

async function api(ctx: AtelierAppContext, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function tool(ctx: AtelierAppContext, name: string, args: Record<string, unknown>) {
  const res = await ctx.app.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const { result } = (await res.json()) as any;
  const text = result.content[0].text as string;
  return result.isError ? { error: text } : JSON.parse(text);
}

function make(ctx: AtelierAppContext, title: string, extra: Record<string, unknown> = {}) {
  return ctx.repo.createArtifact({
    title,
    kind: "markdown",
    content: `# ${title}`,
    visibility: "private",
    authorType: "agent",
    authorLabel: "Agent",
    ...extra,
  } as any);
}

describe("projects", () => {
  it("creates a project on first use and resolves later references by slug or name", () => {
    const ctx = context();
    const a = make(ctx, "One", { project: "Launch Plan" });
    const b = make(ctx, "Two", { project: "launch-plan" });
    expect(a.project).toBe("launch-plan");
    expect(b.project).toBe("launch-plan");
    expect(ctx.repo.projects.list()).toHaveLength(1);
    expect(ctx.repo.projects.get("launch plan")).toMatchObject({ name: "Launch Plan", artifactCount: 2 });
    expect(ctx.repo.listArtifacts({ project: "Launch Plan" })).toHaveLength(2);
  });

  it("keeps artifacts when their project is deleted", async () => {
    const ctx = context();
    const a = make(ctx, "Keep me", { project: "Temp" });
    expect((await api(ctx, "DELETE", "/api/projects/temp")).status).toBe(200);
    expect(ctx.repo.getArtifact(a.id)?.project).toBeNull();
  });

  it("bundles shared modules and data into React, and rewrites references in HTML", async () => {
    const ctx = context();
    await tool(ctx, "project_files", {
      project: "Kit",
      op: "put",
      path: "lib/format.ts",
      content: `import { unit } from "./unit"; export const fmt = (n: number) => n + unit;`,
    });
    await tool(ctx, "project_files", { project: "Kit", op: "put", path: "lib/unit.ts", content: `export const unit = "ms-shared";` });
    await tool(ctx, "project_files", { project: "Kit", op: "put", path: "logo.png", base64: Buffer.from("png").toString("base64") });
    await tool(ctx, "project_files", { project: "Kit", op: "put", path: "theme.css", content: ".shared-theme{color:red}" });

    const app = make(ctx, "App", {
      kind: "react",
      project: "Kit",
      content: `import { fmt } from "@project/lib/format"; import logo from "@project/logo.png"; export default () => <img src={logo} alt={fmt(3)} />;`,
    });
    const react = await api(ctx, "POST", `/api/artifacts/${app.id}/sandbox`, {});
    expect(react.status).toBe(200);
    expect(react.body.html).toContain("ms-shared");
    expect(react.body.html).toMatch(/http:\/\/localhost\/blob\/[0-9a-f]+\/logo\.png/);

    const page = make(ctx, "Page", {
      kind: "html",
      project: "Kit",
      content: `<link rel="stylesheet" href="@project/theme.css"><img src="@project/logo.png">`,
    });
    const html = await api(ctx, "POST", `/api/artifacts/${page.id}/sandbox`, {});
    expect(readable(html.body.html)).toContain(".shared-theme{color:red}");
    expect(html.body.html).toMatch(/<img src="http:\/\/localhost\/blob\//);

    const broken = make(ctx, "Broken", { kind: "react", project: "Kit", content: `import x from "@project/nope"; export default () => x;` });
    const failed = await api(ctx, "POST", `/api/artifacts/${broken.id}/sandbox`, {});
    expect(failed.status).toBe(422);
    expect(failed.body.error).toContain("Shared project file not found");
  });

  it("exposes only referenced shared files publicly, and revokes them when unshared", async () => {
    const ctx = context();
    ctx.repo.projects.ensure("Mixed");
    const put = (path: string) => ctx.repo.projects.putFile("mixed", path, new TextEncoder().encode(path), "You");
    put("used.png");
    put("secret.csv");
    const doc = make(ctx, "Doc", { project: "Mixed", visibility: "public", content: "![x](@project/used.png)" });

    const pub = await api(ctx, "GET", `/api/public/artifacts/${doc.slug}`);
    expect(pub.body.projectFiles.map((f: any) => f.path)).toEqual(["used.png"]);
    expect(JSON.stringify(pub.body)).not.toContain("secret.csv");
    const exported = await ctx.app.request(`/api/public/artifacts/${doc.slug}/export/html`);
    expect(await exported.text()).not.toContain("secret.csv");

    const url = pub.body.projectFiles[0].url;
    expect((await ctx.app.request(url)).status).toBe(200);
    await api(ctx, "POST", `/api/artifacts/${doc.id}/share`, { visibility: "private" });
    expect((await ctx.app.request(url)).status).toBe(404);
  });

  it("finds a shared file however it is named, and no other", () => {
    const paths = ["data/a.json", "data/a.json.bak", "img/my logo.png", "lib/util.ts", "lib/deep/more.ts", "lib/unused.ts"];
    const texts = { "lib/util.ts": `import { more } from "./deep/more";`, "lib/unused.ts": `import "./util.ts"` };
    const usedBy = (text: string) => [...referencedProjectPaths({ "index.html": text }, paths, texts)].sort();
    expect(usedBy(`fetch("@project/data/a.json?v=2")`)).toEqual(["data/a.json"]);
    expect(usedBy("See @project/data/a.json.")).toEqual(["data/a.json"]);
    expect(usedBy("![](@project/data/a.json.bak)")).toEqual(["data/a.json.bak"]);
    expect(usedBy(`<img src="@project/img/my%20logo.png">`)).toEqual(["img/my logo.png"]);
    expect(usedBy("atelier.project.url('img/my logo.png')")).toEqual(["img/my logo.png"]);
    expect(usedBy("atelier.project.url('IMG/My Logo.png')")).toEqual(["img/my logo.png"]);
    // It imports another, without saying which kind of file that is.
    expect(usedBy(`import { a } from "@project/lib/util"`)).toEqual(["lib/deep/more.ts", "lib/util.ts"]);
    expect(usedBy(`const text = "data/a.json"; import "./deep/more"`)).toEqual([]);
  });

  it("finds one whatever way its name is written", () => {
    const paths = ["Größe & Maß.PNG".normalize("NFD"), "constructor", "lib/Util.ts"];
    const usedBy = (text: string) => [...referencedProjectPaths({ "index.html": text }, paths, { "lib/Util.ts": "" })];
    for (const name of ["Größe & Maß.PNG", "größe & maß.png", "Größe &amp; Maß.png", encodeURIComponent("Größe & Maß.png")]) {
      expect(usedBy(`<img src="@project/${name}">`)).toEqual([paths[0]!]);
    }
    expect(usedBy(`<a href="@project/constructor">`)).toEqual(["constructor"]);
    expect(usedBy(`import "@project/lib/util"`)).toEqual(["lib/Util.ts"]);
    expect(usedBy(`<img src="@project/toString">`)).toEqual([]);
  });

  it("serves pages of a project that has a file with a name objects have too", async () => {
    const ctx = context();
    ctx.repo.projects.ensure("Odd");
    for (const path of ["constructor", "a.json"]) ctx.repo.projects.putFile("odd", path, new TextEncoder().encode("[1]"), "You");
    const page = make(ctx, "Page", { kind: "html", project: "Odd", visibility: "public", content: `<script>fetch("@project/a.json")</script>` });
    for (const path of [`/api/artifacts/${page.slug}/export/html`, `/api/public/artifacts/${page.slug}/sandbox`]) {
      expect((await ctx.app.request(path)).status).toBe(200);
    }
  });

  it("does so quickly in projects with a lot of data", () => {
    const row = `{"id":1,"name":"Some name","path":"files/one"},\n`;
    const texts = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`data/${i}.json`, row.repeat(2000)]));
    const start = performance.now();
    const files = { "index.html": Object.keys(texts).map((path) => `<a href="@project/${path}">${path}</a>`).join("") };
    expect(referencedProjectPaths(files, Object.keys(texts), texts).size).toBe(200);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("requires owner auth in production", async () => {
    const ctx = context({ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s3cret-owner" });
    for (const path of ["/api/projects", "/api/inbox", "/api/activity", "/api/artifacts/x/preview"]) {
      expect((await ctx.app.request(path)).status).toBe(401);
    }
  });

  it("packs referenced shared files into the ZIP export", async () => {
    const ctx = context();
    ctx.repo.projects.ensure("Zip");
    ctx.repo.projects.putFile("zip", "data/a.json", new TextEncoder().encode("{}"), "You");
    ctx.repo.projects.putFile("zip", "unused.json", new TextEncoder().encode("{}"), "You");
    const doc = make(ctx, "Z", { project: "Zip", content: "[data](@project/data/a.json)" });
    const res = await ctx.app.request(`/api/artifacts/${doc.id}/export/zip`);
    const names = Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())));
    expect(names).toContain("@project/data/a.json");
    expect(names).not.toContain("@project/unused.json");
  });
});

describe("live updates", () => {
  /** The real server in its own process: WebSockets are handled outside the app that the other tests call. */
  async function serve(env: Record<string, string> = {}): Promise<string> {
    const server = Bun.spawn(["bun", "run", join(import.meta.dir, "../src/index.ts")], {
      env: { ...process.env, ATELIER_MODE: "local", ATELIER_HOST: "127.0.0.1", ATELIER_PORT: "0", ATELIER_DATA_DIR: tempDir(), ...env },
      stdout: "pipe",
      stderr: "inherit",
    });
    cleanups.push(() => server.kill("SIGKILL"));
    let output = "";
    for await (const chunk of server.stdout) {
      output += new TextDecoder().decode(chunk);
      const address = output.match(/listening on http:\/\/(\S+)/)?.[1];
      if (address) return address;
    }
    throw new Error(`The server did not start: ${output}`);
  }

  it("tells every open library page that something changed", async () => {
    const host = await serve();
    // More pages than the 6 HTTP connections a browser has for all its tabs.
    const pages = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const socket = new WebSocket(`ws://${host}/ws/workspace/tab-${i}`);
        const next = () => new Promise((resolve) => (socket.onmessage = (e) => resolve(JSON.parse(String(e.data)))));
        await new Promise((resolve, reject) => {
          socket.onopen = resolve;
          socket.onerror = reject;
        });
        cleanups.push(() => socket.close());
        return { socket, next };
      })
    );
    const changes = pages.map((p) => p.next());
    const created = await fetch(`http://${host}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "New", kind: "markdown", content: "# New" }),
    });
    expect(created.status).toBe(201);
    expect(await Promise.all(changes)).toEqual(pages.map(() => ({ type: "changed" })));

    const pong = pages[0]!.next();
    pages[0]!.socket.send(JSON.stringify({ type: "ping" }));
    expect(await pong).toEqual({ type: "pong" });

    // Tabs from before v0.4.1 ask for this. An answer other than 200 makes them stop, which frees the connection they held.
    expect((await fetch(`http://${host}/api/stream`)).status).toBe(404);
  });

  it("only talks to the owner's own pages", async () => {
    const host = await serve({ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s3cret-owner", ATELIER_API_KEY: "key-1234567890" });
    const status = async (headers: Record<string, string>) => (await fetch(`http://${host}/ws/workspace`, { headers })).status;
    expect(await status({})).toBe(401);
    expect(await status({ authorization: "Bearer key-1234567890", origin: "https://elsewhere.example" })).toBe(403);
    // Allowed in, and then refused only because this is not a WebSocket request.
    expect(await status({ authorization: "Bearer key-1234567890" })).toBe(400);
  });
});

describe("search", () => {
  it("finds words inside documents, ranks title hits first, and tracks edits", () => {
    const ctx = context();
    const body = make(ctx, "Notes", { content: "The heliograph blinked twice over the ridge." });
    const title = make(ctx, "Heliograph manual", { content: "Operating instructions." });
    const hits = ctx.repo.listArtifacts({ query: "heliograph" });
    expect(hits.map((h) => h.id)).toEqual([title.id, body.id]);
    expect(hits[1]!.snippet).toContain("\u0001heliograph\u0002");

    ctx.repo.updateArtifact(body.id, { content: "Nothing here.", replaceAll: false, authorType: "human", authorLabel: "You" });
    expect(ctx.repo.listArtifacts({ query: "heliograph" })).toHaveLength(1);
  });

  it("treats query syntax and LIKE wildcards as plain text", () => {
    const ctx = context();
    make(ctx, "Plain");
    for (const query of ['"', "a AND", "NEAR(", "*", "%", "_", 'pla" OR "x', "\\"]) {
      expect(() => ctx.repo.listArtifacts({ query })).not.toThrow();
    }
    expect(ctx.repo.listArtifacts({ query: "%" })).toHaveLength(0);
    expect(ctx.repo.listArtifacts({ query: "pl" })).toHaveLength(1);
  });

  it("ignores script bodies and embedded data URIs in HTML", () => {
    const ctx = context();
    make(ctx, "Page", {
      kind: "html",
      content: `<script>var zebracode=1</script><p>visible giraffe</p><img src="data:image/png;base64,${"QUFB".repeat(50)}">`,
    });
    expect(ctx.repo.listArtifacts({ query: "zebracode" })).toHaveLength(0);
    expect(ctx.repo.listArtifacts({ query: "QUFBQUFB" })).toHaveLength(0);
    expect(ctx.repo.listArtifacts({ query: "giraffe" })).toHaveLength(1);
  });
});

describe("trash", () => {
  it("hides, restores, and only then purges", async () => {
    const ctx = context();
    const a = make(ctx, "Oops", { slug: "oops-doc", visibility: "public" });
    expect((await api(ctx, "DELETE", `/api/artifacts/${a.id}?permanent=1`)).status).toBe(404);
    expect((await api(ctx, "DELETE", `/api/artifacts/${a.id}`)).status).toBe(200);
    expect((await api(ctx, "GET", `/api/artifacts/${a.id}`)).status).toBe(404);
    expect((await api(ctx, "GET", `/api/public/artifacts/oops-doc`)).status).toBe(404);
    expect((await api(ctx, "GET", `/api/artifacts?trashed=1`)).body.artifacts).toHaveLength(1);

    expect((await api(ctx, "POST", `/api/artifacts/${a.id}/untrash`)).body.artifact.slug).toBe("oops-doc");
    await api(ctx, "DELETE", `/api/artifacts/${a.id}`);
    expect((await api(ctx, "DELETE", `/api/artifacts/${a.id}?permanent=1`)).status).toBe(200);
    expect(ctx.repo.listArtifacts({ trashed: true })).toHaveLength(0);
  });

  it("lets a new artifact reuse a trashed slug", () => {
    const ctx = context();
    const old = make(ctx, "First", { slug: "report" });
    ctx.repo.trashArtifact(old.id);
    expect(make(ctx, "Second", { slug: "report" }).slug).toBe("report");
    expect(ctx.repo.untrashArtifact(old.id)!.slug).toMatch(/^report-old-/);
  });

  it("says that something is in the trash instead of that it doesn't exist", async () => {
    const ctx = context();
    make(ctx, "Report", { slug: "report" });
    ctx.repo.trashArtifact("report");
    for (const [method, path] of [["GET", ""], ["PATCH", ""], ["GET", "/files/index.md"], ["GET", "/annotations"]] as const) {
      const { status, body } = await api(ctx, method, `/api/artifacts/report${path}`, method === "PATCH" ? { content: "x" } : undefined);
      expect([status, body.code]).toEqual([404, "IN_TRASH"]);
    }
    expect((await api(ctx, "GET", "/api/artifacts/nothing")).body.code).toBe("NOT_FOUND");
    expect((await api(ctx, "GET", "/api/public/artifacts/report")).body.code).toBe("NOT_FOUND");
    expect((await api(ctx, "POST", "/api/artifacts/report/untrash")).body.artifact.slug).toBe("report");
  });
});

describe("addresses", () => {
  it("finds an artifact by its slug in any case", async () => {
    const ctx = context();
    const { body } = await api(ctx, "POST", "/api/artifacts", { title: "Q3", slug: "Q3-Report", content: "x", visibility: "public" });
    expect(body.artifact.slug).toBe("q3-report");
    for (const path of ["/api/artifacts/Q3-Report", "/api/artifacts/q3-report", "/api/public/artifacts/Q3-REPORT"]) {
      expect((await api(ctx, "GET", path)).status).toBe(200);
    }
    expect((await api(ctx, "PATCH", "/api/artifacts/Q3-Report", { content: "y" })).body.artifact.latestVersion).toBe(2);
  });

  it("finds a project by its name, also by the one it had first", async () => {
    const ctx = context();
    const slug = ctx.repo.projects.ensure("Sea Birds");
    await api(ctx, "PATCH", "/api/projects/Sea%20Birds", { name: "Waders" });
    for (const name of ["sea-birds", "Sea%20Birds", "sea%20birds", "Waders", "WADERS"]) {
      expect((await api(ctx, "GET", `/api/projects/${name}`)).body.project.slug).toBe(slug);
    }
    expect((await api(ctx, "GET", "/api/projects/Gulls")).status).toBe(404);
  });

  it("makes readable ones from names with accents", () => {
    const ctx = context();
    expect(make(ctx, "Résumé für Ärzte").slug).toMatch(/^resume-fur-arzte-[0-9a-f]{6}$/);
    expect(make(ctx, "研究").slug).toMatch(/^art-[0-9a-f]{6}$/);
    expect(ctx.repo.projects.ensure("Überblick")).toBe("uberblick");
  });
});

describe("sharing", () => {
  it("keeps former slugs working in the studio but never publicly", async () => {
    const ctx = context();
    const a = make(ctx, "Doc", { slug: "leaked-link", visibility: "public" });
    await api(ctx, "POST", `/api/artifacts/${a.id}/share`, { visibility: "public", slug: "fresh-link" });
    expect((await api(ctx, "GET", "/api/artifacts/leaked-link")).body.artifact.slug).toBe("fresh-link");
    expect((await api(ctx, "GET", "/api/public/artifacts/leaked-link")).status).toBe(404);
    expect((await api(ctx, "GET", "/api/public/artifacts/fresh-link")).status).toBe(200);
  });

  it("serves older versions publicly only when the owner opts in", async () => {
    const ctx = context();
    const a = make(ctx, "Doc", { visibility: "public", content: "early draft secret" });
    ctx.repo.updateArtifact(a.id, { content: "final", replaceAll: false, authorType: "human", authorLabel: "You" });
    const old = `/api/public/artifacts/${a.slug}?v=1`;
    expect((await api(ctx, "GET", old)).status).toBe(404);
    await api(ctx, "POST", `/api/artifacts/${a.id}/share`, { visibility: "public", shareHistory: true });
    expect((await api(ctx, "GET", old)).body.files["index.md"]).toBe("early draft secret");
  });
});

describe("links, duplication, inbox", () => {
  it("reports backlinks from wiki links and studio URLs, following renames", () => {
    const ctx = context();
    const target = make(ctx, "Target", { slug: "target-doc" });
    make(ctx, "Wiki", { content: "see [[target-doc|the target]]" });
    make(ctx, "Url", { content: "see http://localhost:4173/a/target-doc" });
    ctx.repo.setShare(target.id, { visibility: "private", slug: "renamed-doc" });
    expect(ctx.repo.getArtifact(target.id)!.backlinks.map((b) => b.title).sort()).toEqual(["Url", "Wiki"]);
  });

  it("duplicates files and assets into a private copy", async () => {
    const ctx = context();
    const a = make(ctx, "Src", { visibility: "public", project: "P" });
    ctx.repo.uploadAsset(a.id, "x.png", "image/png", new Uint8Array([1, 2, 3]));
    const copy = (await api(ctx, "POST", `/api/artifacts/${a.id}/duplicate`, {})).body.artifact;
    expect(copy).toMatchObject({ title: "Src (copy)", visibility: "private", project: a.project, latestVersion: 1 });
    expect(copy.assets[0].filename).toBe("x.png");
    expect(copy.files).toEqual(a.files);
  });

  it("collects open threads across artifacts and logs agent activity", async () => {
    const ctx = context();
    const a = make(ctx, "A");
    const { annotation } = (await api(ctx, "POST", `/api/artifacts/${a.id}/annotations`, { body: "why?" })).body;
    await tool(ctx, "patch_artifact", { idOrSlug: a.id, edits: [{ oldStr: "# A", newStr: "# B" }] });
    expect((await api(ctx, "GET", "/api/inbox")).body.threads[0]).toMatchObject({ body: "why?", artifactTitle: "A" });
    const types = (await api(ctx, "GET", "/api/activity")).body.items.map((i: any) => i.type);
    expect(types).toEqual(["revision_created", "annotation_created"]);
    await tool(ctx, "resolve_annotation", { annotationId: annotation.id });
    expect((await api(ctx, "GET", "/api/inbox")).body.threads).toHaveLength(0);
  });

  it("starring does not count as an update", async () => {
    const ctx = context();
    const a = make(ctx, "A");
    const { artifact } = (await api(ctx, "PATCH", `/api/artifacts/${a.id}`, { starred: true })).body;
    expect(artifact).toMatchObject({ starred: true, updatedAt: a.updatedAt, latestVersion: 1 });
  });
});

describe("durability and upgrades", () => {
  it("delivers comments posted before a restart to a watcher re-arming with its cursor", async () => {
    const dir = tempDir();
    let ctx = boot(dir);
    const a = make(ctx, "Doc");
    const comment = (body: string) => api(ctx, "POST", `/api/artifacts/${a.id}/annotations`, { body });
    await comment("first");
    const { cursor } = (await api(ctx, "GET", `/api/artifacts/${a.id}/wait?after=0`)).body;
    await comment("missed while agent was busy");
    ctx.close();

    ctx = boot(dir);
    cleanups.push(() => ctx.close());
    const woke = (await api(ctx, "GET", `/api/artifacts/${a.id}/wait?after=${cursor}&timeout=1`)).body;
    expect(woke.timedOut).toBe(false);
    expect(woke.events.map((e: any) => e.payload.body)).toEqual(["missed while agent was busy"]);
  });

  it("tells a watcher everything it missed, however much that is", async () => {
    const ctx = context();
    const a = make(ctx, "Doc");
    const publish = (type: ArtifactEventType, payload: Record<string, unknown>) =>
      ctx.events.publish(a.id, { type, authorType: "human", authorLabel: "Ada", payload });
    const wait = async (after: number, timeout = 1) =>
      (await api(ctx, "GET", `/api/artifacts/${a.id}/wait?after=${after}&timeout=${timeout}`)).body;
    const start = ctx.events.getCursor(a.id);
    for (let n = 1; n <= 130; n++) publish("annotation_created", { n });
    for (const summary of ["Shorter, please.", "And in Dutch."]) publish("feedback_dispatched", { summary });

    const missed = await wait(start);
    expect(missed.events).toHaveLength(100);
    expect([missed.events[0].payload.n, missed.earlierEvents]).toEqual([33, 32]);
    expect(missed.prompt).toContain("Shorter, please.\n\nAnd in Dutch.");
    const stream = (await ctx.app.request(`/api/artifacts/${a.id}/events?after=${start}`)).body!.getReader();
    let text = "";
    while (!text.includes("And in Dutch.")) text += new TextDecoder().decode((await stream.read()).value);
    await stream.cancel();
    expect(text.match(/^event: annotation_created$/gm)).toHaveLength(130);

    // Two at the same moment, and a cursor from another library.
    for (const cursor of [missed.cursor, 1_000_000]) {
      const woken = wait(cursor, 5);
      await Bun.sleep(20);
      const n = publish("annotation_created", {}).event.seq;
      publish("annotation_replied", {});
      const { events, cursor: next } = await woken;
      expect([events.map((e: any) => e.seq), next]).toEqual([[n, n + 1], n + 1]);
    }
  });

  it("upgrades a v0.0.16 database in place", () => {
    const dir = tempDir();
    const db = new Database(join(dir, "atelier.db"), { create: true });
    db.exec(`
      CREATE TABLE artifacts (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, kind TEXT NOT NULL,
        entry_file TEXT NOT NULL, project TEXT, thread_id TEXT, tags_json TEXT NOT NULL DEFAULT '[]',
        visibility TEXT NOT NULL DEFAULT 'private', share_token TEXT NOT NULL, latest_revision_id TEXT,
        latest_version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE blobs (hash TEXT PRIMARY KEY, content TEXT NOT NULL, byte_size INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE revisions (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, parent_revision_id TEXT, author_type TEXT NOT NULL, author_label TEXT NOT NULL,
        message TEXT, manifest_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(artifact_id, version));
      INSERT INTO blobs VALUES ('h', 'legacy walrus text', 18, '2026-01-01');
      INSERT INTO revisions VALUES ('r1', 'a1', 1, NULL, 'agent', 'Agent', NULL, '{"index.md":"h"}', '2026-01-01');
      INSERT INTO artifacts VALUES ('a1','legacy','Legacy','markdown','index.md','My Old Project',NULL,'[]','private','t','r1',1,'2026-01-01','2026-01-01');
    `);
    db.close();
    const ctx = boot(dir);
    cleanups.push(() => ctx.close());
    expect(ctx.repo.getArtifact("legacy")).toMatchObject({ project: "my-old-project", starred: false, deletedAt: null });
    expect(ctx.repo.projects.get("my-old-project")).toMatchObject({ name: "My Old Project", updatedAt: "2026-01-01" });
    expect(ctx.repo.listArtifacts({ query: "walrus" })).toHaveLength(1);
  });

  it("outlines and pages large files for agents", async () => {
    const ctx = context();
    const a = make(ctx, "Big", { content: "# Top\n\n```\n# not a heading\n```\n\n## Next\nbody" });
    const outline = await tool(ctx, "get_artifact", { idOrSlug: a.id, outline: true });
    expect(outline.files["index.md"].headings).toEqual([
      { line: 1, level: 1, text: "Top" },
      { line: 7, level: 2, text: "Next" },
    ]);
    const page = await tool(ctx, "get_artifact", { idOrSlug: a.id, lines: { from: 7, to: 8 } });
    expect(page).toMatchObject({ content: "## Next\nbody", totalLines: 8 });
  });

  it("gzips large API responses", async () => {
    const ctx = context();
    const a = make(ctx, "Big", { content: "word ".repeat(4000), visibility: "unlisted" });
    const res = await ctx.app.request(`/api/artifacts/${a.id}`, { headers: { "accept-encoding": "gzip" } });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    const json = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer()))));
    expect(json.artifact.title).toBe("Big");
  });

  it("puts the title of a shared artifact, and only a shared one, in the HTML link previews read", async () => {
    const dist = tempDir();
    writeFileSync(join(dist, "index.html"), "<head><title>Navuln Atelier</title></head>");
    const ctx = context({ ATELIER_WEB_DIST_DIR: dist });
    const shared = make(ctx, `Q3 <script>"plan"`, { visibility: "unlisted" });
    const secret = make(ctx, "Secret plan");
    const page = async (path: string) => (await ctx.app.request(path)).text();
    const html = await page(`/s/${shared.slug}`);
    expect(html).toContain('og:title" content="Q3 &lt;script&gt;&quot;plan&quot;"');
    expect(html).toContain("noindex");
    expect(await page(`/s/${secret.slug}`)).not.toContain("Secret plan");
    expect(await page(`/a/${shared.slug}`)).toContain("<title>Navuln Atelier</title>");
  });

  it("lets agents organize work: projects, shared files, and copies", async () => {
    const ctx = context();
    expect(await tool(ctx, "manage_project", { project: "Launch Plan", description: "Spring launch." })).toMatchObject({
      slug: "launch-plan",
      name: "Launch Plan",
      url: "http://localhost:4173/p/launch-plan",
    });
    await tool(ctx, "manage_project", { project: "launch-plan", name: "Launch" });
    await tool(ctx, "project_files", { project: "launch-plan", op: "put", path: "data/a.json", content: "[1]" });
    const a = make(ctx, "Doc", { project: "launch-plan", visibility: "public" });

    const { projects } = await tool(ctx, "list_projects", {});
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ slug: "launch-plan", name: "Launch", description: "Spring launch.", artifactCount: 1, fileCount: 1 });
    expect(await tool(ctx, "project_files", { project: "Launch Plan", op: "get", path: "data/a.json" })).toMatchObject({ content: "[1]" });

    const copy = await tool(ctx, "duplicate_artifact", { idOrSlug: a.slug, title: "Variant" });
    expect(copy.slug).not.toBe(a.slug);
    expect(ctx.repo.getArtifact(copy.id)).toMatchObject({ title: "Variant", project: "launch-plan", visibility: "private" });

    await tool(ctx, "project_files", { project: "launch-plan", op: "delete", path: "data/a.json" });
    expect(await tool(ctx, "project_files", { project: "launch-plan", op: "get", path: "data/a.json" })).toHaveProperty("error");
    expect(await tool(ctx, "project_files", { project: "nope" })).toHaveProperty("error");
  });
});

describe("uploads from disk", () => {
  const post = async (ctx: AtelierAppContext, path: string, form: FormData) => {
    const res = await ctx.app.request(path, { method: "POST", body: form });
    return { status: res.status, body: (await res.json()) as any };
  };
  const png = (name: string, byte: number) => new File([new Uint8Array([byte])], name, { type: "image/png" });

  it("stores many project files from one request under a prefix", async () => {
    const ctx = context();
    ctx.repo.projects.ensure("Board");
    const form = new FormData();
    form.set("prefix", "mood/");
    form.set("authorLabel", "Agent");
    for (let i = 0; i < 80; i++) form.append("file", png(`${i}.png`, i + 1));
    const { status, body } = await post(ctx, "/api/projects/board/files", form);
    expect(status).toBe(201);
    expect(body.files).toHaveLength(80);
    expect(body.file).toMatchObject({ path: "mood/0.png", authorLabel: "Agent" });
    expect([...ctx.repo.projects.readFile("board", "mood/79.png")!.bytes]).toEqual([80]);
  });

  it("reports refused files and keeps the rest", async () => {
    const ctx = context({ ATELIER_MAX_ASSET_BYTES: "1000" });
    ctx.repo.projects.ensure("Board");
    const form = new FormData();
    form.append("file", new File([new Uint8Array(1001)], "big.png"));
    form.append("file", png("ok.png", 1));
    const { status, body } = await post(ctx, "/api/projects/board/files", form);
    expect(status).toBe(400);
    expect(body.failed.map((f: any) => f.path)).toEqual(["big.png"]);
    expect(ctx.repo.projects.listFiles("board").map((f) => f.path)).toEqual(["ok.png"]);
    form.set("path", "one.png");
    expect((await post(ctx, "/api/projects/board/files", form)).body.error).toContain("prefix");
  });

  it("attaches several assets to an artifact at once", async () => {
    const ctx = context();
    const a = make(ctx, "Holder");
    const form = new FormData();
    form.append("file", png("a.png", 1));
    form.append("file", png("b.png", 2));
    expect((await post(ctx, `/api/artifacts/${a.slug}/assets`, form)).body.assets).toHaveLength(2);
    expect(ctx.repo.listAssets(a.id)).toHaveLength(2);
  });

  it("tells agents how to upload from disk when a path or nothing is given", async () => {
    const ctx = context();
    const a = make(ctx, "Holder");
    const byPath = await tool(ctx, "upload_asset", { idOrSlug: a.slug, localPath: "/tmp/x.png" });
    expect(byPath.error).toContain(`http://localhost:4173/api/artifacts/${a.slug}/assets`);
    const empty = await tool(ctx, "project_files", { project: "board", op: "put", path: "x.png" });
    expect(empty.error).toContain("http://localhost:4173/api/projects/board/files");
  });
});
