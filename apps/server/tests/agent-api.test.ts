import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { ATELIER_VERSION } from "@atelier/shared";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function context(publicUrl = "http://atelier.test"): AtelierAppContext {
  const dir = mkdtempSync(join(tmpdir(), "atelier-api-"));
  const ctx = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: publicUrl }));
  cleanups.push(() => {
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return ctx;
}

async function call(ctx: AtelierAppContext, method: string, path: string, body?: BodyInit | object, headers: Record<string, string> = {}) {
  const raw = body === undefined || typeof body === "string" || body instanceof FormData || body instanceof Uint8Array;
  const res = await ctx.app.request(path, {
    method,
    headers: raw ? headers : { "content-type": "application/json", ...headers },
    body: raw ? (body as BodyInit) : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, body: json };
}

async function tool(ctx: AtelierAppContext, name: string, args: Record<string, unknown>) {
  const res = await call(
    ctx,
    "POST",
    "/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { accept: "application/json, text/event-stream" }
  );
  const message = res.body.error?.message ?? res.body.result.content[0].text;
  return res.body.error || res.body.result.isError ? { error: message } : JSON.parse(message);
}

const PNG = new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3]);
const form = (fields: Record<string, string>, files: Array<[string, string | Uint8Array]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  for (const [name, content] of files) f.append("file", new File([content as BlobPart], name));
  return f;
};

describe("files on disk", () => {
  it("publishes a page with its images in one request, and the images load by name", async () => {
    const ctx = context();
    const { status, body } = await call(
      ctx,
      "POST",
      "/api/artifacts",
      form({ title: "Board", project: "Moods", tags: "a, b" }, [
        ["index.html", `<style>body{background:url(logo.png)}</style><img src="logo.png"><img src="./assets/logo.png"><img src="gone.png">`],
        ["logo.png", PNG],
      ])
    );
    expect(status).toBe(201);
    expect(body).toMatchObject({ kind: "html", entryFile: "index.html", project: "moods", version: 1, filePaths: ["index.html"] });
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings[0]).toContain("gone.png");
    expect(ctx.repo.getArtifact(body.id)!.tags).toEqual(["a", "b"]);
    const { html } = (await call(ctx, "POST", `/api/artifacts/${body.slug}/sandbox`, { theme: "light" })).body;
    expect(html.match(/\/blob\/[0-9a-f]+\/logo\.png/g)!.length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('src="gone.png"');
  });

  it("infers the kind and entry file", async () => {
    const ctx = context();
    const make = async (files: string[], fields = {}) =>
      (await call(ctx, "POST", "/api/artifacts", form(fields, files.map((f) => [f, "x"])))).body;
    expect(await make(["data.json", "notes.md"])).toMatchObject({ kind: "markdown", entryFile: "notes.md", title: "data.json" });
    expect(await make(["util.ts", "Chart.tsx", "App.tsx"])).toMatchObject({ kind: "react", entryFile: "App.tsx" });
    expect(await make(["talk.md"], { kind: "deck" })).toMatchObject({ kind: "deck", entryFile: "talk.md" });
    // The same names as when they are dropped on the library.
    for (const name of ["notes.txt", "NOTES.MARKDOWN"]) expect(await make([name])).toMatchObject({ kind: "markdown", entryFile: name });
    expect(await make(["flow.mermaid"])).toMatchObject({ kind: "mermaid", entryFile: "flow.mermaid" });
    // A `.txt` that comes with a page is not the page.
    expect(await make(["robots.txt", "page.html"])).toMatchObject({ kind: "html", entryFile: "page.html" });
    expect(await make(["constructor", "md"])).toMatchObject({ kind: "html", entryFile: "constructor" });
    expect(await make(["requirements.txt", "main.py"])).toMatchObject({ kind: "markdown", entryFile: "requirements.txt" });
    expect((await make(["a.html"], { kind: "nope" })).error).toContain("kind");
    expect((await make(["a.html"], { titel: "x" })).error).toContain("titel");
  });

  it("keeps both the content and the files of one request", async () => {
    const ctx = context();
    const a = await tool(ctx, "create_artifact", { title: "A", content: "<p>one</p>", files: { "data.json": "{}" } });
    expect(a).toMatchObject({ kind: "html", entryFile: "index.html" });
    expect(ctx.repo.getArtifact(a.id)!.files).toEqual({ "data.json": "{}", "index.html": "<p>one</p>" });
    await tool(ctx, "update_artifact", { idOrSlug: a.slug, content: "<p>two</p>", files: { "data.json": "[]" } });
    expect(ctx.repo.getArtifact(a.id)!.files).toEqual({ "data.json": "[]", "index.html": "<p>two</p>" });
    const both = { idOrSlug: a.slug, content: "<p>three</p>", files: { "index.html": "<p>four</p>" } };
    expect((await tool(ctx, "update_artifact", both)).error).toContain("Send only one");
  });

  it("finds the main file by its name, also after a rename", async () => {
    const ctx = context();
    const a = await tool(ctx, "create_artifact", { title: "A", files: { "data.json": "{}", "notes.md": "# A" } });
    expect(a).toMatchObject({ kind: "markdown", entryFile: "notes.md" });
    const renamed = { idOrSlug: a.slug, files: { "report.md": "# A" }, deleteFiles: ["notes.md"] };
    expect(await tool(ctx, "update_artifact", renamed)).toMatchObject({ entryFile: "report.md" });
  });

  it("replaces, adds and reads source files as raw text", async () => {
    const ctx = context();
    const a = (await call(ctx, "POST", "/api/artifacts", { title: "Page", content: "<p>one</p>" })).body.artifact;
    const url = `/api/artifacts/${a.slug}/files`;
    const put = await call(ctx, "PUT", `${url}/index.html?message=Second&ifVersion=1`, "<p>två 🎨</p>");
    expect(put.body).toMatchObject({ version: 2, slug: a.slug });
    expect((await call(ctx, "PUT", `${url}/css/site.css`, "p{}")).body.filePaths).toEqual(["index.html", "css/site.css"]);
    const got = await call(ctx, "GET", `${url}/index.html`);
    expect(got.text).toBe("<p>två 🎨</p>");
    // Must never render on the studio's own origin.
    expect(got.headers.get("content-type")).toContain("text/plain");
    expect(got.headers.get("content-disposition")).toContain("attachment");
    expect((await call(ctx, "GET", `${url}/index.html?v=1`)).text).toBe("<p>one</p>");
    expect((await call(ctx, "GET", `${url}/nope.txt`)).body).toMatchObject({ code: "NOT_FOUND" });
    expect((await call(ctx, "PUT", `${url}/a.png`, PNG)).body.code).toBe("BINARY_FILE");
    expect(await call(ctx, "PUT", `${url}/index.html?ifVersion=1`, "stale")).toMatchObject({ status: 409 });
    expect((await call(ctx, "PUT", `${url}/%2e%2e%2fx`, "x")).status).toBeGreaterThanOrEqual(400);
  });

  it("handles files named like properties that every object inherits", async () => {
    const ctx = context();
    const page = { "index.html": "<p>One</p>" };
    const missing = await call(ctx, "POST", "/api/artifacts", { title: "A", files: page, entryFile: "constructor" });
    expect(missing).toMatchObject({ status: 400, body: { error: 'entryFile "constructor" is not one of the files: index.html' } });
    const { slug } = (await call(ctx, "POST", "/api/artifacts", { title: "A", files: page })).body.artifact;
    const patch = { filePath: "constructor", edits: [{ oldStr: "One", newStr: "Two" }] };
    expect((await call(ctx, "POST", `/api/artifacts/${slug}/patch`, patch)).body.error).toContain('File "constructor" not found');
    expect((await tool(ctx, "get_artifact", { idOrSlug: slug, filePath: "toString" })).error).toContain('File "toString" not found');

    await tool(ctx, "update_artifact", { idOrSlug: slug, files: { constructor: "One\n", toString: "Two\n" } });
    expect((await tool(ctx, "patch_artifact", { idOrSlug: slug, ...patch })).version).toBe(3);
    await tool(ctx, "update_artifact", { idOrSlug: slug, deleteFiles: ["toString"] });
    const changes = async (fromVersion: number, toVersion: number) => {
      const { body } = await call(ctx, "GET", `/api/artifacts/${slug}/diff?from=${fromVersion}&to=${toVersion}`);
      return body.diff.files.map((file: { path: string; status: string }) => `${file.path} ${file.status}`);
    };
    expect(await changes(1, 2)).toEqual(["constructor added", "toString added"]);
    expect(await changes(2, 4)).toEqual(["constructor modified", "toString deleted"]);
    expect((await call(ctx, "GET", `/api/artifacts/${slug}/files/constructor`)).text).toBe("Two\n");
  });

  it("refuses to patch a missing file named like an inherited property while the artifact is open in a tab", async () => {
    const ctx = context();
    const { id } = (await call(ctx, "POST", "/api/artifacts", { title: "A", files: { "index.html": "<p>One</p>" } })).body.artifact;
    expect(ctx.collab.join({ id: "tab", artifactId: id, send: () => {}, isBehind: () => false, close: () => {} })).toBe(true);
    for (const filePath of ["constructor", "toString"]) {
      const edits = [{ oldStr: "One", newStr: "Two" }];
      expect((await call(ctx, "POST", `/api/artifacts/${id}/patch`, { filePath, edits })).body.error).toContain(`File "${filePath}" not found`);
      expect((await tool(ctx, "patch_artifact", { idOrSlug: id, filePath, edits })).error).toContain(`File "${filePath}" not found`);
    }
    expect(ctx.repo.getArtifact(id)!.latestVersion).toBe(1);
  });

  it("unpacks a zipped folder into a new project and serves files back", async () => {
    const ctx = context();
    const zip = zipSync({ "a/one.png": PNG, "two.json": strToU8("{}"), "__MACOSX/a/._one.png": PNG, ".DS_Store": PNG });
    const res = await call(ctx, "POST", "/api/projects/fresh/files?prefix=img", zip, { "content-type": "application/zip" });
    expect(res.status).toBe(201);
    expect(res.body.files.map((f: any) => f.path).sort()).toEqual(["img/a/one.png", "img/two.json"]);
    const raw = await ctx.app.request("/api/projects/fresh/files/img/a/one.png");
    expect(new Uint8Array(await raw.arrayBuffer())).toEqual(PNG);
    expect((await call(ctx, "PUT", "/api/projects/fresh/files/raw.bin", PNG)).body.file.byteSize).toBe(8);
    expect((await call(ctx, "POST", "/api/projects/fresh/files", new Uint8Array([1, 2]), { "content-type": "application/zip" })).status).toBe(400);
    const evil = zipSync({ "../../etc/x": strToU8("x"), "ok.txt": strToU8("x") });
    const partial = await call(ctx, "POST", "/api/projects/fresh/files", evil, { "content-type": "application/zip" });
    expect(partial.body.failed).toHaveLength(1);
    expect(partial.body.files.map((f: any) => f.path)).toEqual(["ok.txt"]);
  });
});

describe("telling agents what went wrong", () => {
  it("returns compile errors and broken references with the write", async () => {
    const ctx = context();
    const bad = await tool(ctx, "create_artifact", { title: "App", kind: "react", content: "export default function App() { return <div> }" });
    expect(bad.buildError).toContain("App.tsx");
    const missing = await tool(ctx, "create_artifact", { title: "Lost", kind: "react", content: `import { a } from "./lost";\nexport default () => <p>{a}</p>;` });
    expect(missing.buildError).toContain("File not found: ./lost");
    const fixed = await tool(ctx, "update_artifact", { idOrSlug: bad.slug, content: "export default () => <div>ok</div>" });
    expect(fixed.buildError).toBeUndefined();
    expect(fixed.warnings).toBeUndefined();
    const patched = await tool(ctx, "patch_artifact", {
      idOrSlug: bad.slug,
      edits: [{ oldStr: "<div>ok</div>", newStr: `<img src={window.atelier.assets.url("a.png")} />` }],
    });
    expect(patched.warnings[0]).toContain('"a.png" is not uploaded');
    const doc = await tool(ctx, "create_artifact", {
      title: "Doc",
      kind: "markdown",
      project: "p",
      content: "![x](@project/no.png) ![y](https://e.com/a.png) `![z](code.png)`\n```\n![w](fence.png)\n```",
    });
    expect(doc.warnings).toHaveLength(1);
    expect(doc.warnings[0]).toContain("@project/no.png");
  });

  it("rejects unknown arguments instead of ignoring them", async () => {
    const ctx = context();
    const a = await tool(ctx, "create_artifact", { title: "A", content: "x" });
    expect((await tool(ctx, "update_artifact", { idOrSlug: a.slug, visibility: "public" })).error).toContain("visibility");
    const rest = await call(ctx, "PATCH", `/api/artifacts/${a.slug}`, { visibility: "public" });
    expect(rest).toMatchObject({ status: 400, body: { code: "VALIDATION_ERROR" } });
    expect(rest.body.error).toContain("visibility");
    expect((await tool(ctx, "update_artifact", { idOrSlug: a.slug, entryFile: "nope.html" })).error).toContain("nope.html");
  });

  it("refuses a rewrite based on an old version", async () => {
    const ctx = context();
    const a = await tool(ctx, "create_artifact", { title: "A", content: "one" });
    await tool(ctx, "update_artifact", { idOrSlug: a.slug, content: "two", ifVersion: 1 });
    expect((await tool(ctx, "update_artifact", { idOrSlug: a.slug, content: "three", ifVersion: 1 })).error).toContain("Now at v2");
    expect(await call(ctx, "PATCH", `/api/artifacts/${a.slug}`, { content: "x", ifVersion: 1 })).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
    expect(ctx.repo.getArtifact(a.id)!.latestVersion).toBe(2);
  });

  it("names the very value it refuses", async () => {
    const reply = await call(context(), "POST", "/api/artifacts", { title: "A", content: "x", tags: ["fine", ""] });
    expect(reply.status).toBe(400);
    expect(reply.body.error).toStartWith("tags.1: ");
  });

  it("shortens what only describes the rest, and keeps comments whole", async () => {
    const ctx = context();
    const long = `${"word ".repeat(1000)}end`;
    const cut = (chars: number) => `${long.slice(0, chars - 1)}…`;
    const { id } = await tool(ctx, "create_artifact", { title: long, content: "<p>x</p>", tags: [long], message: long, authorLabel: long });
    expect(ctx.repo.getArtifact(id)).toMatchObject({ title: cut(200), tags: [cut(40)] });
    expect(ctx.repo.getArtifact(id)!.revisions[0]).toMatchObject({ message: cut(2000), authorLabel: cut(80) });
    // An emoji is never cut in half.
    const { body } = await call(ctx, "PATCH", `/api/artifacts/${id}`, { title: `${"x".repeat(198)}🎨🎨` });
    expect(body.artifact.title).toBe(`${"x".repeat(198)}…`);

    const comment = (words: string) =>
      call(ctx, "POST", `/api/artifacts/${id}/annotations`, { body: words, anchor: { type: "element", selector: "p", quote: long } });
    expect((await comment(long)).body.annotation).toMatchObject({ body: long, anchor: { quote: cut(500) } });
    expect(await comment("x".repeat(100_001))).toMatchObject({ status: 400, body: { error: "body: Must be at most 100,000 characters" } });
  });

  it("answers every failure with a message and a code", async () => {
    const ctx = context();
    const a = (await call(ctx, "POST", "/api/artifacts", { title: "A", content: "x" })).body.artifact;
    const cases: Array<[string, string, object | undefined, number]> = [
      ["GET", "/api/artifacts?kind=bogus", undefined, 400],
      ["GET", "/api/artifacts?limit=0", undefined, 400],
      ["GET", "/api/artifacts/none", undefined, 404],
      ["GET", "/api/artifacts/none/annotations", undefined, 404],
      ["GET", "/api/artifacts/none/feedback", undefined, 404],
      ["GET", "/api/artifacts/none/kv", undefined, 404],
      ["GET", "/api/artifacts/none/kv/k", undefined, 404],
      ["PUT", "/api/artifacts/none/kv/k", { value: 1 }, 404],
      ["DELETE", "/api/artifacts/none/kv/k", undefined, 404],
      ["PUT", `/api/artifacts/${a.id}/kv/k`, { val: 1 }, 400],
      ["GET", "/api/artifacts/none/diff", undefined, 404],
      ["GET", "/api/artifacts/none/export/zip", undefined, 404],
      ["POST", `/api/artifacts/${a.id}/annotations`, {}, 400],
      ["POST", `/api/artifacts/${a.id}/patch`, {}, 400],
      ["POST", `/api/artifacts/${a.id}/patch`, { edits: [{ oldStr: "zzz", newStr: "y" }] }, 409],
      ["POST", `/api/artifacts/${a.id}/revisions/x/restore`, {}, 400],
      ["POST", "/api/annotations/none/replies", { body: "x" }, 404],
      ["GET", "/api/projects/none", undefined, 404],
      ["GET", "/api/projects/none/files/x", undefined, 404],
      ["DELETE", "/api/assets/none", undefined, 404],
      ["GET", "/api/nope", undefined, 404],
      ["POST", "/api/nope", {}, 404],
    ];
    for (const [method, path, body, status] of cases) {
      const res = await call(ctx, method, path, body);
      expect([method, path, res.status]).toEqual([method, path, status]);
      expect([path, typeof res.body?.error, typeof res.body?.code]).toEqual([path, "string", "string"]);
    }
  });
});

describe("large replies", () => {
  it("leaves out files that would flood the caller, and says how to get them", async () => {
    const ctx = context();
    const big = "row\n".repeat(50_000);
    const a = await tool(ctx, "create_artifact", { title: "Big", kind: "html", files: { "index.html": "<p>hi</p>", "data.csv": big } });
    const read = await tool(ctx, "get_artifact", { idOrSlug: a.slug });
    expect(read.files).toEqual({ "index.html": "<p>hi</p>" });
    expect(read.omittedFiles[0]).toMatchObject({ path: "data.csv", bytes: 200_000 });
    expect(read.omittedFiles[0].download).toContain(`/api/artifacts/${a.slug}/files/data.csv`);
    expect((await tool(ctx, "get_artifact", { idOrSlug: a.slug, filePath: "data.csv", lines: { from: 1, to: 2 } })).content).toBe("row\nrow");
    await tool(ctx, "update_artifact", { idOrSlug: a.slug, files: { "data.csv": big.replaceAll("row", "new"), "index.html": "<p>yo</p>" } });
    const diff = await tool(ctx, "get_diff", { idOrSlug: a.slug, fromVersion: 1, toVersion: 2 });
    expect(diff.unified.length).toBeLessThanOrEqual(80_000);
    expect(diff.truncated).toContain("filePath");
    const one = await tool(ctx, "get_diff", { idOrSlug: a.slug, fromVersion: 1, toVersion: 2, filePath: "index.html" });
    expect(one).toMatchObject({ additions: 1, deletions: 1 });
    expect(one.unified).not.toContain("data.csv");
  });
});

describe("commands for the shell", () => {
  it("do what they are for, whatever a file is called, and show why something is refused", async () => {
    let ctx: AtelierAppContext;
    const server = Bun.serve({ port: 0, fetch: (req) => ctx.app.fetch(req) });
    ctx = context(String(server.url));
    const dir = mkdtempSync(join(tmpdir(), "atelier-shell-"));
    cleanups.push(() => {
      void server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    });
    const run = async (command: string) => {
      const shell = Bun.spawn(["sh", "-c", command], { cwd: dir, stdout: "pipe", stderr: "inherit" });
      return { output: await new Response(shell.stdout).text(), code: await shell.exited };
    };

    const [name, large] = ["it's $(touch harm).csv", "row\n".repeat(50_000)];
    const a = await tool(ctx, "create_artifact", { title: "Page", files: { "index.html": "<p>one</p>", [name]: large } });
    const { omittedFiles } = await tool(ctx, "get_artifact", { idOrSlug: a.slug });
    expect(await run(omittedFiles[0].download)).toEqual({ output: "", code: 0 });
    expect(readdirSync(dir)).toEqual([name]);
    expect(readFileSync(join(dir, name), "utf8")).toBe(large);

    const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
    const { instructions } = (await call(ctx, "POST", "/mcp", hello, { accept: "application/json, text/event-stream" })).body.result;
    const send = instructions.match(/`(curl [^`]*-T index\.html [^`]*)`/)[1].replace("<slug>", a.slug);
    writeFileSync(join(dir, "index.html"), "<p>two</p>");
    expect(JSON.parse((await run(send)).output)).toMatchObject({ version: 2 });
    ctx.repo.updateArtifact(a.id, { files: { "index.html": "<p>two, and what a person has added</p>" }, authorType: "human", authorLabel: "Ada" } as any);
    const refused = await run(send);
    expect(refused.code).toBe(22);
    expect(refused.output).toContain("and what a person has added");
  });
});

describe("trash and reference", () => {
  it("lets an agent undo its own delete", async () => {
    const ctx = context();
    const a = await tool(ctx, "create_artifact", { title: "Oops", content: "x" });
    await tool(ctx, "delete_artifact", { idOrSlug: a.slug });
    expect((await tool(ctx, "list_artifacts", { trashed: true })).artifacts[0].slug).toBe(a.slug);
    expect((await tool(ctx, "undelete_artifact", { idOrSlug: a.slug })).slug).toBe(a.slug);
    expect((await tool(ctx, "undelete_artifact", { idOrSlug: a.slug })).error).toContain("Not in Trash");
  });

  it("serves its own guide with working addresses", async () => {
    const ctx = context();
    const skill = await ctx.app.request("http://my.host:9/api/skill");
    const text = await skill.text();
    expect(text).toContain("A=http://my.host:9 ");
    // Agents have copies of it, and need to see when one is out of date.
    expect(text).toContain(`Matches Navuln Atelier ${ATELIER_VERSION}.`);
    expect(text).not.toContain("127.0.0.1:4173");
    expect((await call(ctx, "GET", "/api/docs")).text).toContain("REST API");
  });
});
