import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SANDBOX_STATE_MARK } from "@atelier/shared";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { BuiltPages, bundleReactFiles, type BundleResult } from "../src/runtime/bundler.js";
import { PageFiles } from "../src/runtime/page.js";
import { readable } from "./helpers.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

function context(env: Record<string, string> = {}): AtelierAppContext {
  const dir = mkdtempSync(join(tmpdir(), "atelier-files-"));
  const ctx = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173", ...env }));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => ctx.close());
  cleanups.reverse();
  return ctx;
}

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg"/>`;
const page = (texts: Record<string, string>, urls: Record<string, string> = {}) => new PageFiles({ texts, urls }, "index.html");
const embedded = (type: string, text: string) => `data:${type};base64,${Buffer.from(text).toString("base64")}`;
const SVG = embedded("image/svg+xml;charset=utf-8", LOGO);

describe("what the HTML of a page names", () => {
  const files = page(
    { "logo.svg": LOGO, "a & b.svg": LOGO, "img/deep.svg": LOGO, "notes.txt": "Notes", "app.js": "go()", "about.html": "<p>" },
    { "photo.png": "/blob/1/photo.png", "img_wide.png": "/blob/2/img_wide.png", "@project/map.png": "/blob/3/map.png" }
  );

  const changed: Array<[string, string]> = [
    [`<img src="logo.svg">`, `<img src="${SVG}">`],
    [`<img alt='a > b' src=./logo.svg?v=2>`, `<img alt='a > b' src="${SVG}">`],
    [`<IMG SRC = '/logo.svg#view'>`, `<IMG SRC = "${SVG}#view">`],
    [`<img src="a%20&amp;%20b.svg">`, `<img src="${SVG}">`],
    [`<img src="img/deep.svg" srcset="logo.svg 1x, photo.png 2x,img/deep.svg 3x">`, `<img src="${SVG}" srcset="${SVG} 1x, /blob/1/photo.png 2x,${SVG} 3x">`],
    // Uploaded one by one, files have lost their folders.
    [`<img src="pictures/logo.svg"><img src="assets/photo.png"><img src="img/wide.png">`, `<img src="${SVG}"><img src="/blob/1/photo.png"><img src="/blob/2/img_wide.png">`],
    [`<video poster="photo.png"><source src="@project/map.png"></video>`, `<video poster="/blob/1/photo.png"><source src="/blob/3/map.png"></video>`],
    [`<svg><image xlink:href="logo.svg"/></svg><object data="logo.svg"></object>`, `<svg><image xlink:href="${SVG}"/></svg><object data="${SVG}"></object>`],
    [`<div style="background:url('logo.svg')">`, `<div style="background:url(${SVG})">`],
    [`<p style='font-family:"A"; background:url(photo.png)'>`, `<p style="font-family:&quot;A&quot;; background:url(/blob/1/photo.png)">`],
    [`<style>i { background: url( "logo.svg" ) }</style>`, `<style>i { background: url(${SVG}) }</style>`],
    [`<a href="photo.png">`, `<a href="/blob/1/photo.png">`],
    [`<div data-bg="@project/map.png">`, `<div data-bg="/blob/3/map.png">`],
    [`<script>x.innerHTML = '<img src="photo.png">'; y = "url(logo.svg)"; z = "@project/map.png"</script>`, `<script>x.innerHTML = '<img src="/blob/1/photo.png">'; y = "url(${SVG})"; z = "/blob/3/map.png"</script>`],
  ];
  for (const [before, after] of changed) it(before, () => expect(files.html(before)).toBe(after));

  const kept = [
    `<!-- <img src="logo.svg"> -->`,
    `<pre>&lt;img src="logo.svg"&gt;</pre>`,
    `<textarea><img src="logo.svg"></textarea>`,
    `<img src="https://example.com/logo.svg"><img src="data:image/png;base64,AA"><img src="#logo.svg">`,
    `<img src="missing.svg"><img src="index.html"><img src="constructor">`,
    `<img data-src="logo.svg" alt="logo.svg" title='src="logo.svg"'>`,
    // The script in the page answers these, as it knows the name to download a file under.
    `<a href="notes.txt">Notes</a><a href="about.html">About</a><svg><use href="logo.svg#home"/></svg>`,
    `<script>const src = "logo.svg"; img.src = "photo.png";</script>`,
    `<b title="@project/none.png">`,
  ];
  for (const html of kept) it(`leaves ${html}`, () => expect(files.html(html)).toBe(html));

  it("keeps how scripts and stylesheets are loaded", () => {
    const { html } = {
      html: page({ "a.css": "b{}", "a.js": "go()" }).html(`<link media="print" href="a.css" rel="stylesheet"><script defer src="a.js" onload="ready()"></script>`),
    };
    expect(html).toMatch(/^<link media="print" href="data:text\/css;charset=utf-8;base64,\w+=*" rel="stylesheet"><script crossorigin defer src="data:text\/javascript/);
    expect(html).toEndWith(` onload="ready()"></script>`);
    // The name that errors in it are reported under.
    expect(readable(html)).toContain("go()\n//# sourceURL=a.js");
  });

  it("leaves a page alone that has no other files", () => {
    const html = `<img src="logo.svg"><style>a{background:url(x.png)}</style><script type="module">import "./x.js"</script>`;
    expect(page({ "index.html": html }).html(html)).toBe(html);
    expect(page({ "index.html": html }, { "@project/x.png": "/blob/1" }).html(html)).toBe(html);
  });
});

describe("files that name others", () => {
  it("looks for them from the folder a stylesheet is in", () => {
    const files = page(
      { "css/main.css": `@import "parts/box.css"; a{background:url(../img/logo.svg)}`, "css/parts/box.css": `b{background:url("../../photo.png")}`, "img/logo.svg": LOGO },
      { "photo.png": "/blob/1/photo.png" }
    );
    const css = readable(files.html(`<link rel="stylesheet" href="css/main.css">`));
    expect(css).toContain(`@import "b{background:url(/blob/1/photo.png)}"; a{background:url(${LOGO})}`);
  });

  it("ends when two lead to each other", () => {
    const css = page({ "a.css": `@import "b.css"; a{}`, "b.css": `@import "a.css"; b{}` });
    expect(readable(css.html(`<link rel="stylesheet" href="a.css">`))).toContain(`@import "@import "a.css"; b{}"; a{}`);
    const frames = page({ "one.html": `<iframe src="two.html"></iframe>`, "two.html": `<iframe src="one.html"></iframe>` });
    expect(readable(frames.html(`<iframe src="one.html"></iframe>`))).toContain(`<iframe src="<iframe src="<iframe src="one.html">`);
  });

  it("puts module scripts into one with what they import", async () => {
    const files = page(
      {
        "js/main.js": `import { two } from "./lib/two.js"; import data from "../data.json"; import "../a.css"; import photo from "../photo.png"; import logo from "../logo.svg"; import shader from "./a.glsl"; import * as d3 from "d3"; import x from "https://esm.sh/x"; show(two, data.n, photo, logo, shader, d3, x, new URL("./y", import.meta.url));`,
        "js/lib/two.js": `import { one } from "/js/one.js"; export const two = one + "-two";`,
        "js/one.js": `export const one = "one";`,
        "js/a.glsl": "void main() {}",
        "logo.svg": LOGO,
        "js/late.js": `export * from "./one.js"; export const late = "late";`,
        "typed.ts": `const n: number = 1; run(n as number);`,
        "tool.js": `export const tool = "tool";`,
        "data.json": `{"n": "from json"}`,
        "a.css": `.imported{}`,
      },
      { "photo.png": "/blob/1/photo.png" }
    );
    const html = `
      <script type="importmap">{"imports": {"d3": "https://cdn.jsdelivr.net/npm/d3@7/+esm", "tools/": "./"}}</script>
      <script type="module" src="js/main.js"></script>
      <script type="module" src="typed.ts"></script>
      <script type="module">import { tool } from "tools/tool.js"; use(tool, "</scr" + "ipt>");</script>
      <script>import("./js/late.js").then(go)</script>`;
    await files.bundleModules(html);
    expect(files.problems).toEqual([]);
    const out = readable(files.html(html));
    for (const part of [`"one"`, `"-two"`, `"from json"`, `"/blob/1/photo.png"`, `"${LOGO}"`, `"void main() {}"`, `.imported{}`, `"tool"`, `"late"`]) expect(out).toContain(part);
    // Where the page itself says a package is, or a site, that holds.
    expect(out).toContain(`from "d3"`);
    expect(out).toContain(`from "https://esm.sh/x"`);
    expect(out).toContain(`new URL("./y", new URL("js/main.js", self.document?.baseURI ?? "file:///").href)`);
    expect(out).toContain("run(n);");
    expect(out).not.toMatch(/from "\.|: number/);
    expect(out).toMatch(/import\("import|import\("\/\/|import\("var|import\("/);
  });

  it("keeps what several module scripts import a single module", async () => {
    const files = page({
      "store.js": `export const store = { made: "the store" };`,
      "one.js": `import { store } from "./store.js"; one(store);`,
      "lazy.js": `import { store } from "./store.js"; import("./one.js"); lazy(store);`,
    });
    const html = `<script type="module" src="store.js"></script><script type="module" src="one.js"></script>
      <script type="module">import { store } from "./store.js"; import("./lazy.js"); inline(store);</script>`;
    await files.bundleModules(html);
    expect(files.problems).toEqual([]);
    const scripts = [...files.html(html).matchAll(/ src="data:[^,]+,([^"]+)"|<script type="module">([^<]+)/g)];
    const codes = scripts.map(([, src, text]) => (src ? Buffer.from(src, "base64").toString() : text!));
    const [first, ...others] = codes.map((code) => code.match(/from "(data:[^"]+)"/)?.[1]);
    expect(readable(first!)).toContain(`made: "the store"`);
    // To browsers, what comes from one address is one module.
    expect(others).toEqual([first, first]);
    expect(readable(codes[2]!)).toContain("lazy(store)");
    expect(readable(codes[2]!)).toContain("one(store)");
  });

  it("copes with module scripts that load each other", async () => {
    const files = page({ "a.js": `import("./b.js").then(a);`, "b.js": `import("./a.js").then(b);` });
    await files.bundleModules(`<script type="module" src="a.js"></script><script type="module" src="b.js"></script>`);
    expect(files.problems).toEqual([]);
    for (const code of Object.values(files.ownFiles())) expect(readable(code)).toMatch(/then\(a\)[\s\S]*then\(b\)|then\(b\)[\s\S]*then\(a\)/);
  });

  it("resolves modules named like properties that every object inherits", async () => {
    const texts = { "App.tsx": `import { label } from "./constructor"; export default () => <p>{label}</p>;` };
    const withModule = { ...texts, "constructor.ts": `export const label = "from the module";` };
    expect((await bundleReactFiles({ texts: withModule, urls: {} }, "App.tsx")).code).toContain("from the module");
    await expect(bundleReactFiles({ texts, urls: {} }, "App.tsx")).rejects.toThrow("./constructor");
  });

  it("says why a module script cannot run", async () => {
    const files = page({ "main.js": `import "./gone.js";` });
    await files.bundleModules(`<script type="module" src="main.js"></script><script type="module">import { a } from "./main.js"; a b</script>`);
    expect(files.problems.sort()).toEqual([
      'A module script will not run. inline-script-1.js:1:33: Expected ";" but found "b"',
      "A module script will not run. main.js:1:7: File not found: ./gone.js",
    ]);
    const alone = page({});
    await alone.bundleModules(`<script type="module">import "./gone.js"</script>`);
    expect(alone.problems).toEqual(["A module script will not run. inline-script-1.js:1:7: File not found: ./gone.js"]);
  });

  it("gives workers what they name, because nothing reaches into them", async () => {
    const files = page({
      "work/old.js": `importScripts("./part.js"); fetch("../data.json");`,
      "work/part.js": "self.part = 3;",
      "work/new.js": `import { two } from "./two.js"; fetch("data.json", { signal }); post(two);`,
      "work/two.js": `export const two = "from two";`,
      "app.js": `new Worker("work/new.js", { type: "module" }); fetch("data.json");`,
      "data.json": `{"n": 1}`,
    });
    const html = `<script src="app.js"></script><script>new Worker(new URL("./work/old.js", import.meta.url))</script>`;
    await files.bundleModules(html);
    expect([...files.workers].sort()).toEqual(["work/new.js", "work/old.js"]);
    const own = files.ownFiles();
    expect(readable(own["work/old.js"]!)).toContain(`importScripts("self.part = 3;\n//# sourceURL=work/part.js"); fetch("{"n": 1}");`);
    expect(readable(own["work/new.js"]!)).toContain(`"from two"`);
    expect(readable(own["work/new.js"]!)).toContain(`fetch("{"n": 1}", { signal })`);
    // What the page asks for is found when it does.
    expect(readable(own["app.js"]!)).toContain(`fetch("data.json")`);
  });
});

describe("telling the agent", () => {
  async function warningsOf(files: Record<string, string>, env: Record<string, string> = {}): Promise<string[]> {
    const res = await context(env).app.request("/api/artifacts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Page", files }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { warnings?: string[] }).warnings ?? [];
  }

  it("names what a page asks for and doesn't have", async () => {
    const warnings = await warningsOf({
      "index.html": `<link rel="stylesheet" href="style.css"><img src="gone.png"><a href="about.html">About</a><a href="./index.html#top">Top</a>
        <script src="https://cdn.example.com/lib.js"></script><script type="module" src="main.js"></script>
        <script>fetch("numbers.json"); new Worker("work.js"); import("./later.js"); fetch("https://api.example.org/v1"); atelier.assets.url("model.glb");</script>
        <iframe src="https://video.example.net/1"></iframe><script type="importmap">{"imports": {"x": "https://maps.example.com/x.js"}}</script>`,
      "style.css": `@import url("https://styles.example.com/a.css"); a { background: url(lost.svg) }`,
      "main.js": `import "./gone.js";`,
      "other.js": `import y from "https://modules.example.com/y.js"; importScripts("https://scripts.example.com/z.js");`,
    });
    const sites = ["cdn.example.com", "api.example.org", "video.example.net", "maps.example.com", "styles.example.com", "modules.example.com", "scripts.example.com"];
    const missing = ["gone.png", "lost.svg", "numbers.json", "work.js", "later.js", "model.glb", "about.html", "./gone.js"];
    for (const name of [...missing, ...sites]) expect(warnings.join("\n")).toContain(name);
    expect(warnings).toHaveLength(missing.length + 1);
  });

  it("allows sites by scheme or `*`", async () => {
    const files = { "index.html": `<script src="https://a.example.com/x.js"></script><script src="http://b.example.com/x.js"></script>` };
    const blocked = async (ATELIER_ALLOWED_CDNS: string) => {
      const warnings = (await warningsOf(files, { ATELIER_ALLOWED_CDNS })).join("\n");
      return ["a.example.com", "b.example.com"].filter((site) => warnings.includes(site));
    };
    expect(await blocked("https:")).toEqual(["b.example.com"]);
    expect(await blocked("http:")).toEqual([]);
    expect(await blocked("*")).toEqual([]);
    expect(await blocked("*.example.org")).toEqual(["a.example.com", "b.example.com"]);
  });

  it("has nothing to say about pages that work, or only show code", async () => {
    const working = {
      "index.html": `<link rel="icon" href="favicon.ico"><link rel="stylesheet" href="css/a.css"><img src="logo.svg"><img src="https://example.com/a.png">
        <script src="https://cdn.jsdelivr.net/npm/d3@7"></script><link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">
        <a href="table.csv" download>Table</a><a href="https://example.com/x.html">x</a><a href="/a/other">Other</a>
        <pre>&lt;img src="sample.png"&gt; fetch("sample.json") fetch("https://api.example.com")</pre><!-- <img src="old.png"> -->
        <template><img src="{{photo}}"></template><script>fetch(\`\${name}.json\`); fetch("table.csv"); img.src = \`\${name}.png\`;</script>`,
      "css/a.css": `a { background: url(../logo.svg) url(#shadow) url(data:image/png;base64,AA) }`,
      "logo.svg": LOGO,
      "table.csv": "a,b",
    };
    expect(await warningsOf(working)).toEqual([]);
    expect(await warningsOf({ "index.md": "![Logo](logo.svg) [Table](table.csv) `![x](no.png)`", "logo.svg": LOGO, "table.csv": "a" })).toEqual([]);
    const app = `import logo from "./logo.svg"; new Worker(new URL("./work.ts", import.meta.url)); export default () => <img src={logo} />;`;
    expect(await warningsOf({ "App.tsx": app, "logo.svg": LOGO, "work.ts": "const n: number = 1;" })).toEqual([]);
    expect(await warningsOf({ "App.tsx": app, "logo.svg": LOGO, "work.ts": `import "./gone";` })).toEqual([
      "A module script will not run. work.ts:1:7: File not found: ./gone",
    ]);
  });
});

describe("whole artifacts", () => {
  it("start with the studio's own script, except in a downloaded copy", async () => {
    const ctx = context();
    const content = `<html><head><title>P</title><script>first()</script></head><body><p>Hi</p></body></html>`;
    const { id } = ctx.repo.createArtifact({ title: "P", files: { "index.html": content }, visibility: "private", authorType: "agent", authorLabel: "Agent" });
    const res = await ctx.app.request(`/api/artifacts/${id}/sandbox`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const { html } = (await res.json()) as { html: string };
    // The studio puts what the page had stored in place of the mark.
    expect(html.split(SANDBOX_STATE_MARK)).toHaveLength(2);
    expect(html.indexOf(SANDBOX_STATE_MARK)).toBeLessThan(html.indexOf("first()"));
    const copy = await (await ctx.app.request(`/api/artifacts/${id}/export/html`)).text();
    expect(copy).not.toContain(SANDBOX_STATE_MARK);
    expect(copy).toContain("window.atelier = ");
  });

  it("serve their files to scripts, and only where there are any", async () => {
    const ctx = context();
    const render = async (files: Record<string, string>, path = "sandbox") => {
      const { id } = ctx.repo.createArtifact({ title: "P", files, visibility: "private", authorType: "agent", authorLabel: "Agent" });
      const res = await ctx.app.request(`/api/artifacts/${id}/${path}`, path === "sandbox" ? { method: "POST", headers: { "content-type": "application/json" }, body: "{}" } : {});
      return path === "sandbox" ? ((await res.json()) as { html: string }).html : res.text();
    };
    // They are inlined into one function, so no two of them may declare the same name.
    const check = (html: string) => void new Function(/<script>\n\(function\(\) \{\n([\s\S]*?)\}\)\(\);\n<\/script>/.exec(html)![1]!);
    const alone = await render({ "index.html": "<p>Hi" });
    check(alone);
    expect(alone).not.toContain("window.fetch = ");
    expect(alone).toContain("const findFile = () => null");

    const data = embedded("application/json;charset=utf-8", `{"n":1}`);
    const both = { "index.html": "<html><head><title>P</title></head><body>Hi", "data.json": `{"n":1}` };
    for (const html of [await render(both), await render(both, "export/html")]) {
      check(html);
      expect(html).toContain(`"assets":{"data.json":"${data}"}`);
      expect(html.match(/window\.fetch = /g)).toHaveLength(1);
      // Read from disk, a browser has nothing else to go by.
      expect(html).toStartWith(`<html><head>\n<meta charset="UTF-8">`);
    }

    // What a React artifact imports is in its bundle already.
    const react = await render({ "App.tsx": `import n from "./data.json"; import "./a.css"; export default () => <p>{n.n}</p>;`, "data.json": `{"n":1}`, "a.css": "p{}", "more.csv": "a" });
    expect(react).toContain(`"assets":{"more.csv":"${embedded("text/csv;charset=utf-8", "a")}"}`);
  });
});

it("keeps built pages by their size, the ones that were opened last", () => {
  const built = new BuiltPages(100);
  const page = (length: number): BundleResult => ({ code: "x".repeat(length), styles: [], files: [], externalImports: [], compileMs: 1, cached: false });
  const kept = () => ["a", "b", "c", "d"].filter((key) => built.get(key)).join("");
  built.set("a", page(40));
  built.set("b", page(40));
  built.get("a");
  built.set("c", page(40));
  expect(kept()).toBe("ac");
  built.set("c", page(60));
  expect(kept()).toBe("ac");
  built.set("d", page(101));
  expect(kept()).toBe("");
  built.set("b", page(100));
  expect(kept()).toBe("b");
});
