import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { folderOf, normalizeFilePath, SANDBOX_STATE_MARK, type ArtifactDetail } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import type { PreviewWanted } from "../db/previews.js";
import { writeZip } from "../zip.js";
import { bundleReactFiles, type SourceFiles } from "./bundler.js";
import { PageFiles } from "./page.js";

export interface SandboxRenderOptions {
  artifact: ArtifactDetail;
  /** What it can load by name, from `collectResources`. */
  resources: SourceFiles;
  config: AtelierConfig;
  nonce: string;
  theme: "light" | "dark";
  studioMode: boolean;
  publicOrigin: string;
  standaloneExport?: boolean;
  /** Has the page send its host one picture of itself, for the library. */
  picture?: PreviewWanted;
}

const script = (name: string) => readFileSync(new URL(`./${name}.client.js`, import.meta.url), "utf8");
const FRAME_SCRIPT = script("frame");
const FILES_SCRIPT = script("files");
const BRIDGE_SCRIPT = script("bridge");
const PICTURE_SCRIPT = script("picture");

const NO_COMMENTS = "  const atelierComments = null;";
let commentsScript: string | undefined;
/** Comments on a page of the studio. They find words in the same way as those on documents, so this shares code with the app. */
function commentsOnPage(): string {
  try {
    commentsScript ??= esbuild.buildSync({
      entryPoints: [fileURLToPath(new URL("./comments.client.ts", import.meta.url))],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "atelierComments",
      target: "es2022",
      minify: true,
      charset: "utf8",
    }).outputFiles[0]!.text;
    return commentsScript;
  } catch (err) {
    console.error("[sandbox] Pages open without comments:", err);
    return NO_COMMENTS;
  }
}

/**
 * Safely neutralizes any closing `</script` sequence (including whitespace/newlines)
 * and escapes `<` in JSON payloads embedded into `<script>` tags.
 */
function safeScriptText(source: string): string {
  return source.replace(/<\/script/gi, "<\\/script");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function safeStyleText(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function buildCsp(config: AtelierConfig, publicOrigin: string): string {
  if (config.sandboxOffline) {
    return [
      `default-src 'self' ${publicOrigin} data: blob: 'unsafe-inline'`,
      `script-src 'unsafe-inline' 'unsafe-eval' data: blob:`,
      `style-src 'unsafe-inline' data: blob:`,
      `font-src 'self' ${publicOrigin} data: blob:`,
      `img-src 'self' ${publicOrigin} data: blob:`,
      `connect-src 'self' ${publicOrigin} data: blob:`,
      `media-src 'self' ${publicOrigin} data: blob:`,
      `worker-src blob: data:`,
    ].join("; ");
  }

  const cdnList = config.allowedCdns.join(" ");
  return [
    `default-src 'self' ${publicOrigin} ${cdnList} data: blob: 'unsafe-inline'`,
    `script-src 'unsafe-inline' 'unsafe-eval' ${cdnList} data: blob:`,
    `style-src 'unsafe-inline' ${cdnList} https://fonts.googleapis.com data: blob:`,
    `font-src 'self' ${publicOrigin} ${cdnList} https://fonts.gstatic.com data: blob:`,
    `img-src 'self' ${publicOrigin} ${cdnList} https: data: blob:`,
    // The font hosts are here so that a picture of the page can embed the fonts it uses.
    `connect-src 'self' ${publicOrigin} ${cdnList} https://fonts.googleapis.com https://fonts.gstatic.com data: blob:`,
    `media-src 'self' ${publicOrigin} https: data: blob:`,
    `worker-src blob: data:`,
  ].join("; ");
}

/** `assets` are the artifact's other files, for scripts that ask for them by name. */
function buildBridgeScript(opts: SandboxRenderOptions, page: PageFiles, assets: Record<string, string>): string {
  const needsFiles =
    Object.keys(assets).length > 0 || Object.values(opts.artifact.files).some((text) => text.includes("@project/"));
  const bootstrapData = safeJsonForScript({
    nonce: opts.nonce,
    theme: opts.theme,
    studioMode: opts.studioMode,
    standalone: Boolean(opts.standaloneExport),
    addresses: opts.standaloneExport ? [] : opts.config.addresses,
    artifact: {
      id: opts.artifact.id,
      slug: opts.artifact.slug,
      title: opts.artifact.title,
      kind: opts.artifact.kind,
      version: opts.artifact.latestVersion,
    },
    entryFile: opts.artifact.entryFile,
    assets,
    projectFiles: page.sharedFiles(),
    problems: page.problems,
  });

  const picture = opts.picture
    ? `
${safeScriptText(PICTURE_SCRIPT)}
  sendPicture((picture) => postToHost(Object.assign({ type: "picture", theme: currentTheme }, picture)), ${opts.picture === "wide"});
`
    : "";

  return `
<script>
(function() {
  const CFG = ${bootstrapData};
${opts.standaloneExport ? "" : `  const STATE = ${SANDBOX_STATE_MARK};\n${safeScriptText(FRAME_SCRIPT)}`}
${needsFiles ? safeScriptText(FILES_SCRIPT) : "  const findFile = () => null, downloadOf = () => undefined;"}
${opts.studioMode ? safeScriptText(commentsOnPage()) : NO_COMMENTS}
${safeScriptText(BRIDGE_SCRIPT)}${picture}})();
</script>`;
}

export async function renderSandboxHtml(opts: SandboxRenderOptions): Promise<{
  html: string;
  compileMs: number;
  cached: boolean;
}> {
  const { artifact, config, publicOrigin, resources } = opts;
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${buildCsp(config, publicOrigin)}">`;
  const page = new PageFiles(resources, artifact.entryFile);
  const bridgeWith = (assets: Record<string, string>) => buildBridgeScript(opts, page, assets);
  const entry = artifact.files[artifact.entryFile] ?? Object.values(artifact.files)[0] ?? "";

  // 1. Direct HTML artifacts
  if (artifact.kind === "html") {
    await page.bundleModules(entry);
    let html = page.html(entry);
    // Opened from disk, a page that doesn't say how it is written is read as something else by Safari.
    const injectHead = `<meta charset="UTF-8">\n${cspTag}\n${bridgeWith(page.ownFiles())}`;
    if (/<head[^<>]*>/i.test(html)) {
      html = html.replace(/<head([^<>]*)>/i, (_m, attrs: string) => `<head${attrs}>\n${injectHead}`);
    } else if (/<html[^<>]*>/i.test(html)) {
      html = html.replace(/<html([^<>]*)>/i, (_m, attrs: string) => `<html${attrs}>\n<head>${injectHead}</head>`);
    } else {
      html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${injectHead}</head><body>${html}</body></html>`;
    }
    return { html, compileMs: 0, cached: true };
  }

  // 2. React / 3D / TSX Deck artifacts (compiled via esbuild VFS)
  if (
    artifact.kind === "react" ||
    artifact.kind === "3d" ||
    (artifact.kind === "deck" && /\.(tsx|ts|jsx|js)$/i.test(artifact.entryFile))
  ) {
    const bundle = await bundleReactFiles(resources, artifact.entryFile);
    await page.bundleModules();
    // What it imports is in there already.
    const isBuilt = (name: string) =>
      !page.workers.has(name) && (bundle.files.includes(name) || /\.(?:[cm]?[jt]s|[jt]sx|css)$/i.test(name));
    const styles = bundle.styles.map((name) => page.css(resources.texts[name]!, folderOf(name)));
    const tailwindCdn = config.sandboxOffline
      ? ""
      : `<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>`;

    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
${bridgeWith(page.ownFiles(isBuilt))}
${tailwindCdn}
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body, #atelier-root {
    margin: 0;
    padding: 0;
    width: 100%;
    min-height: 100%;
    height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    background: var(--bg, #ffffff);
    color: var(--fg, #000000);
  }
  html[data-theme="dark"], html[data-theme="dark"] body, html[data-theme="dark"] #atelier-root {
    --bg: #000000;
    --fg: #ffffff;
    background: #000000;
    color: #ffffff;
  }
  ${safeStyleText(styles.join("\n"))}
</style>
</head>
<body>
<div id="atelier-root"></div>
<script type="module">
${safeScriptText(bundle.code)}
</script>
</body>
</html>`;
    return { html, compileMs: bundle.compileMs, cached: bundle.cached };
  }

  const bridge = bridgeWith(page.ownFiles());

  // 3. SVG standalone render
  if (artifact.kind === "svg") {
    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
<style>
  html, body { margin:0; padding:0; width:100%; height:100%; display:grid; place-items:center; background:#fff; color:#000; overflow:auto; }
  html[data-theme="dark"], html[data-theme="dark"] body { background:#000; color:#fff; }
  svg { max-width:100%; max-height:100%; height:auto; }
</style>
${bridge}
</head>
<body>${page.html(entry)}</body>
</html>`;
    return { html, compileMs: 0, cached: true };
  }

  // 4. Mermaid standalone export
  if (artifact.kind === "mermaid") {
    const safeSrc = safeJsonForScript(entry);
    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
<style>
  html, body { margin:0; padding:24px; width:100%; min-height:100%; display:grid; place-items:center; background:#fff; color:#000; box-sizing:border-box; }
  html[data-theme="dark"], html[data-theme="dark"] body { background:#000; color:#fff; }
</style>
${bridge}
</head>
<body>
<div id="diagram"></div>
<script type="module">
  import mermaid from "https://esm.sh/mermaid@11.6.0";
  const src = ${safeSrc};
  async function draw(theme) {
    mermaid.initialize({ startOnLoad: false, theme: theme === "dark" ? "dark" : "neutral", securityLevel: "strict" });
    const { svg } = await mermaid.render("mmd-" + Date.now(), src);
    document.getElementById("diagram").innerHTML = svg;
  }
  draw(window.atelier.theme);
  window.atelier.onThemeChange(draw);
</script>
</body>
</html>`;
    return { html, compileMs: 0, cached: true };
  }

  // 5. Markdown & Keynote Slide Deck standalone HTML export (safe JSON escaping + deck nav)
  const isDeck = artifact.kind === "deck";
  const safeMd = safeJsonForScript(page.markdown(entry));
  const katexLink = config.sandboxOffline
    ? ""
    : `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css" />`;

  const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
${katexLink}
<style>
  html, body { margin:0; padding:0; background:#fff; color:#000; font-family:-apple-system,BlinkMacSystemFont,"Inter",sans-serif; min-height:100vh; }
  html[data-theme="dark"], html[data-theme="dark"] body { background:#000; color:#fff; }
  main { max-width:780px; margin:0 auto; padding:32px 24px; line-height:1.7; font-size:15px; }
  pre, code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; background:rgba(127,127,127,0.12); border-radius:2px; }
  pre { padding:14px; overflow:auto; }
  code { padding:2px 5px; }
  pre code { background:none; padding:0; }
  img, svg { max-width:100%; height:auto; }
  blockquote { margin:16px 0; padding:4px 16px; border-left:2px solid currentColor; opacity:.8; }
  @media print { .deck-nav { display:none; } }
  table { width:100%; border-collapse:collapse; margin:16px 0; }
  th, td { border-bottom:1px solid rgba(127,127,127,0.28); padding:8px; text-align:left; }
  .deck-nav { position:fixed; bottom:0; left:0; right:0; height:40px; border-top:1px solid rgba(127,127,127,0.25); background:inherit; display:flex; align-items:center; justify-content:space-between; padding:0 16px; font-family:ui-monospace,monospace; font-size:12px; }
  .deck-nav button { border:1px solid rgba(127,127,127,0.35); background:transparent; color:inherit; padding:4px 10px; cursor:pointer; }
</style>
${bridge}
</head>
<body>
<main id="md-root"></main>
${isDeck ? `<div class="deck-nav"><button id="prev">← Prev</button><span id="ctr"></span><button id="next">Next →</button></div>` : ""}
<script type="module">
  import { marked } from "https://esm.sh/marked@15.0.12";
  import DOMPurify from "https://esm.sh/dompurify@3.2.4";
  import renderMath from "https://esm.sh/katex@0.16.22/dist/contrib/auto-render.mjs";
  const raw = ${safeMd}.replace(/\\r\\n/g, "\\n").replace(/^---\\n[\\s\\S]*?\\n---\\n/, (m) => /^[\\w-]+:/m.test(m) ? "" : m);
  const enhance = async (el) => {
    renderMath(el, { delimiters: [{ left: "$$", right: "$$", display: true }], throwOnError: false });
    const blocks = el.querySelectorAll("code.language-mermaid");
    if (blocks.length === 0) return;
    const { default: mermaid } = await import("https://esm.sh/mermaid@11.6.0");
    mermaid.initialize({ startOnLoad: false, theme: "${opts.theme === "dark" ? "dark" : "neutral"}", securityLevel: "strict" });
    let n = 0;
    for (const code of blocks) {
      try {
        const { svg } = await mermaid.render("m" + Date.now() + "-" + n++, code.textContent);
        code.parentElement.outerHTML = svg;
      } catch {}
    }
  };
  const root = document.getElementById("md-root");
  if (${isDeck ? "true" : "false"}) {
    const slides = raw.split(/\\n---\\s*\\n/g).map((s) => s.trim()).filter(Boolean);
    let idx = 0;
    const render = () => {
      root.innerHTML = DOMPurify.sanitize(marked.parse(slides[idx] || "", { gfm: true }), { ADD_DATA_URI_TAGS: ["a"] });
      enhance(root);
      document.getElementById("ctr").textContent = (idx + 1) + " / " + slides.length;
    };
    document.getElementById("prev").onclick = () => { idx = Math.max(0, idx - 1); render(); };
    document.getElementById("next").onclick = () => { idx = Math.min(slides.length - 1, idx + 1); render(); };
    window.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === " ") { idx = Math.min(slides.length - 1, idx + 1); render(); }
      if (e.key === "ArrowLeft") { idx = Math.max(0, idx - 1); render(); }
    });
    render();
  } else {
    root.innerHTML = DOMPurify.sanitize(marked.parse(raw, { gfm: true }), { ADD_DATA_URI_TAGS: ["a"] });
    enhance(root);
  }
</script>
</body>
</html>`;
  return { html, compileMs: 0, cached: true };
}

export function exportArtifactZip(
  artifact: ArtifactDetail,
  binaryAssets: Array<{ filename: string; bytes: Uint8Array }> = [],
  sharedFiles: Array<{ path: string; bytes: Uint8Array }> = []
): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(artifact.files)) entries[normalizeFilePath(path)] = Buffer.from(content);
  for (const { filename, bytes } of binaryAssets) {
    entries[`assets/${normalizeFilePath(filename).replace(/\//g, "_")}`] = bytes;
  }
  for (const { path, bytes } of sharedFiles) entries[`@project/${normalizeFilePath(path)}`] = bytes;
  const readme = [
    `# ${artifact.title}`,
    ``,
    `- Slug: \`${artifact.slug}\``,
    `- Kind: \`${artifact.kind}\``,
    `- Entry: \`${artifact.entryFile}\``,
    `- Revision: v${artifact.latestVersion}`,
    `- Assets: ${binaryAssets.length}`,
    `- Exported from Navuln Atelier`,
  ].join("\n");
  entries["README.md"] ??= Buffer.from(readme);
  return writeZip(entries);
}
