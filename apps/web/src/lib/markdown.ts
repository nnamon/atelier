import { Marked, Renderer, type Token, type Tokens } from "marked";
import markedFootnote from "marked-footnote";
import DOMPurify from "dompurify";
import { decodeName, findFile } from "@atelier/shared";
import { isHtmlTag } from "./htmlTags.js";

/**
 * Splits a Markdown presentation deck on `---` horizontal rules, normalizing CRLF,
 * dropping frontmatter, and ignoring `---` lines inside fenced code blocks.
 */
export function splitMarkdownSlides(raw: string): string[] {
  const lines = splitFrontmatter(raw).body.split("\n");
  const slides: string[] = [];
  let current: string[] = [];
  let inFence = false;
  let fenceChar = "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence && (trimmed.startsWith("```") || trimmed.startsWith("~~~"))) {
      inFence = true;
      fenceChar = trimmed.slice(0, 3);
      current.push(line);
      continue;
    }
    if (inFence) {
      if (trimmed.startsWith(fenceChar)) inFence = false;
      current.push(line);
      continue;
    }
    if (/^---+\s*$/.test(trimmed)) {
      const joined = current.join("\n").trim();
      if (joined) slides.push(joined);
      current = [];
      continue;
    }
    current.push(line);
  }
  const tail = current.join("\n").trim();
  if (tail) slides.push(tail);
  return slides.length > 0 ? slides : ["# Empty Deck\n\nSeparate slides with `---`."];
}

const FRONTMATTER = /^---[ \t]*\n((?:[ \t]*#.*\n|[ \t]*\n)*[\w-]+[ \t]*:[\s\S]*?)\n---[ \t]*(?:\n|$)/;

/** How many characters at the start of a document are YAML frontmatter. */
export const propertiesLength = (text: string): number => FRONTMATTER.exec(text)?.[0].trimEnd().length ?? 0;

/** Splits YAML frontmatter off a document. Values stay as written; this only feeds a properties table. */
export function splitFrontmatter(raw: string): { properties: Array<[string, string]>; body: string } {
  const src = raw.replace(/\r\n/g, "\n");
  const match = src.match(FRONTMATTER);
  if (!match) return { properties: [], body: src };
  const properties: Array<[string, string]> = [];
  for (const line of match[1]!.split("\n")) {
    const pair = line.match(/^([\w-]+)[ \t]*:[ \t]*(.*)$/);
    if (pair) {
      properties.push([pair[1]!, pair[2]!.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/^\[(.*)\]$/, "$1")]);
    } else if (/^\s*-\s+/.test(line) && properties.length > 0) {
      const last = properties[properties.length - 1]!;
      last[1] = [last[1], line.replace(/^\s*-\s+/, "").trim()].filter(Boolean).join(", ");
    }
  }
  return { properties: properties.filter(([, v]) => v), body: src.slice(match[0].length) };
}

/** GitHub-style heading slug, so `[text](#some-heading)` links written for GitHub keep working. */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// -------------------- Task lists --------------------

const TASK_LINE = /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+\S/;

/** Offsets of the character between the brackets of every `- [ ]` item, in document order. */
export function findTaskMarks(src: string): number[] {
  const marks: number[] = [];
  let offset = 0;
  let fence = "";
  for (const line of src.split("\n")) {
    const opener = line.match(/^[ \t>]*(```+|~~~+)/)?.[1];
    if (fence) {
      if (opener?.startsWith(fence)) fence = "";
    } else if (opener) {
      fence = opener;
    } else if (TASK_LINE.test(line)) {
      marks.push(offset + line.search(/\[[ xX]\]/) + 1);
    }
    offset += line.length + 1;
  }
  return marks;
}

// -------------------- Rendering --------------------

export interface MarkdownOptions {
  /** Maps `chart.png` or `@project/data.csv` to a loadable URL; null leaves the reference alone. */
  resolveUrl?: (href: string) => string | null;
  /** Where `[[slug]]` points: the studio, or the public share page. */
  linkBase?: "/a/" | "/s/";
  /** Render task checkboxes enabled, for a view that handles toggling them. */
  interactiveTasks?: boolean;
}

/** Finds what an artifact's text names: its other files, which come as `data:` URIs, its assets, and its project's shared files. */
export function urlResolver(artifact: {
  files: Record<string, string>;
  entryFile: string;
  assets: Array<{ filename: string; url: string }>;
  projectFiles: Array<{ path: string; url: string }>;
}): (href: string) => string | null {
  const { [artifact.entryFile]: _main, ...texts } = artifact.files;
  const urls: Record<string, string> = {};
  for (const { filename, url } of artifact.assets) urls[filename] = url;
  for (const { path, url } of artifact.projectFiles) urls[`@project/${path}`] = url;
  const names = { ...texts, ...urls };
  return (href) => {
    const name = findFile(href, names);
    if (name === undefined) return null;
    const type = /\.svg$/i.test(name) ? "image/svg+xml" : "text/plain";
    // Made once, though a document is rendered again with every letter that is typed.
    return (urls[name] ??= `data:${type};charset=utf-8,${encodeURIComponent(texts[name]!)}`);
  };
}

type Katex = typeof import("katex").default;
let katex: Katex | null = null;
let katexLoading: Promise<void> | null = null;

/** Lets a chunk that already bundles KaTeX hand it over, so math renders on the first pass. */
export function provideKatex(instance: Katex): void {
  katex = instance;
}

/** KaTeX is large and most documents have no math, so it loads on first use. */
export function loadKatex(): Promise<void> {
  katexLoading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([m]) => {
    katex = m.default;
  });
  return katexLoading;
}

/** Marks output that should be re-rendered once `loadKatex()` resolves. */
export const MATH_PENDING = "data-math-pending";

function renderMath(expr: string, displayMode: boolean): string {
  if (!katex) return `<code ${MATH_PENDING}>${escapeHtml(expr)}</code>`;
  const source = `class="katex" data-tex="${escapeHtml(expr)}"`;
  return katex.renderToString(expr, { displayMode, throwOnError: false }).replace('class="katex"', () => source);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const CALLOUTS: Record<string, string> = {
  note: "note",
  info: "note",
  abstract: "note",
  summary: "note",
  todo: "note",
  tip: "tip",
  hint: "tip",
  success: "tip",
  check: "tip",
  done: "tip",
  important: "important",
  question: "important",
  example: "important",
  quote: "note",
  warning: "warning",
  attention: "warning",
  caution: "danger",
  danger: "danger",
  error: "danger",
  bug: "danger",
  failure: "danger",
};

/** The colour of a callout such as `[!NOTE]`, or undefined when it is none. */
export const calloutTone = (kind: string): string | undefined => CALLOUTS[kind.toLowerCase()];

/** `[[slug#section|label]]` */
export const WIKILINK = /\[\[([a-z0-9][a-z0-9-]{1,62})(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/gi;
const WIKILINK_HERE = new RegExp(`^${WIKILINK.source}`, "i");

/** `$x^2$`, without a space just inside the dollars and without a digit after them, or `\(x^2\)`. */
export const INLINE_MATH = /(?<![\\$\d])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)|(?<!\\)\\\(([^\n]+?)\\\)/g;

/** What an `INLINE_MATH` match says, or undefined if it is no formula: "$5 to $10", or brackets that are only escaped. */
export function inlineFormula([, inDollars, inBrackets]: RegExpMatchArray): string | undefined {
  if (inDollars !== undefined) return /^\d[\d,.\s]*(?:and|to|or|-)?\s*$/i.test(inDollars) ? undefined : inDollars;
  return isWords(inBrackets!) ? undefined : inBrackets;
}

const isWords = (expr: string): boolean => /\p{L}{4,}/u.test(expr) && !/[\\^_=+<>{}|/*]/.test(expr);

/** Whether text that stands alone between `\[` and `\]` is a formula and not a remark or a source, such as `\[1\]`. */
export const isDisplayFormula = (expr: string): boolean => !isWords(expr) && !/^[\d\s,.–-]*$/.test(expr);

/** `$$…$$`, or `\[…\]` on lines of its own. */
const DISPLAY_MATH = /\$\$([\s\S]+?)\$\$|(?<=^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)\\\[((?:(?!\n[ \t>]*\n)[\s\S])+?)\\\](?=[ \t]*[.,;]?[ \t]*$)/gm;

// Parsing is synchronous, so the current call's options and counters can live in module scope.
let options: MarkdownOptions = {};
let taskCount = 0;
let slugCounts = new Map<string, number>();

// -------------------- Source lines --------------------

/** 1-based source line each block starts on; becomes `data-line`, which keeps your place across views. */
let sourceLines = new WeakMap<object, number>();
/** The lines the parser gets, and the line of the document each of them is. */
let parsedLines: string[] = [];
let lineNumbers: number[] = [];

/** How far down to look for a block. Some lines before it, such as definitions of links, may have left no trace. */
const MAX_SKIPPED_LINES = 500;

/**
 * Finds the line each block starts on by its first words, below the block before it. The parser says how long a block was
 * too, but not always right: it drops some lines and counts others twice. Returns the line after the last block.
 */
function assignLines(tokens: Token[], start: number): number {
  let next = start;
  for (const token of tokens) {
    if (token.type === "space" || token.type === "footnotes") continue;
    const [first = "", ...others] = token.raw.trim().split("\n");
    let at = next;
    while (at < next + MAX_SKIPPED_LINES && parsedLines[at]?.includes(first) === false) at++;
    if (!parsedLines[at]?.includes(first)) at = next;
    sourceLines.set(token, lineNumbers[at] ?? 1);

    if (token.type === "list") {
      let itemStart = at;
      for (const item of (token as Tokens.List).items) itemStart = assignLines([item], itemStart);
    } else if (token.type === "list_item") {
      const { loose, tokens: inner } = token as Tokens.ListItem;
      inner.forEach((it, i) => {
        // The parser would wrap these in paragraphs it makes up, which carry no line.
        if (loose && it.type === "text" && inner[i - 1]?.type !== "text" && inner[i + 1]?.type !== "text") it.type = "paragraph";
      });
      assignLines(inner, at);
    } else if (token.type === "blockquote") {
      assignLines((token as Tokens.Blockquote).tokens, at);
    }
    const isText = token.type === "text" || token.type === "paragraph";
    next = at + 1 + others.filter((it) => !isText || it.trim()).length;
  }
  return next;
}

const lineAttr = (token: object): string => {
  const line = sourceLines.get(token);
  return line ? ` data-line="${line}"` : "";
};

const resolve = (href: string) => options.resolveUrl?.(href) ?? href;

function linkTag(href: string, title: string | null | undefined, inner: string): string {
  const url = resolve(href);
  if (url !== href && url.startsWith("data:")) {
    const name = decodeName(href.replace(/[?#].*$/, "")).replace(/^.*\//, "");
    return `<a href="${escapeHtml(url)}" download="${escapeHtml(name)}">${inner}</a>`;
  }
  const isExternal = url !== href || (/^https?:\/\//i.test(url) && !url.startsWith(`${globalThis.location?.origin}/`));
  return `<a href="${escapeHtml(url.replace(/^\/a\//, options.linkBase ?? "/a/"))}"${title ? ` title="${escapeHtml(title)}"` : ""}${
    isExternal ? ' target="_blank" rel="noopener noreferrer"' : ""
  }>${inner}</a>`;
}

const markdown = new Marked({
  gfm: true,
  breaks: false,
  extensions: [
    {
      name: "wikilink",
      level: "inline",
      start: (src: string) => src.indexOf("[["),
      tokenizer(src: string) {
        const m = src.match(WIKILINK_HERE);
        if (!m) return undefined;
        return { type: "wikilink", raw: m[0], slug: m[1]!, hash: m[2] ?? "", label: m[3] ?? m[1]! };
      },
      renderer(token) {
        const hash = token.hash ? `#${slugifyHeading(token.hash.slice(1))}` : "";
        const href = `${options.linkBase ?? "/a/"}${token.slug.toLowerCase()}${hash}`;
        return `<a class="md-wikilink" href="${escapeHtml(href)}">${escapeHtml(token.label)}</a>`;
      },
    },
  ],
  renderer: {
    paragraph(token) {
      return `<p${lineAttr(token)}>${this.parser.parseInline(token.tokens)}</p>\n`;
    },
    heading(token) {
      const { tokens, depth } = token;
      const inner = this.parser.parseInline(tokens);
      const base = slugifyHeading(this.parser.parseInline(tokens, this.parser.textRenderer).replace(/&(?:amp|lt|gt|quot|#39);/g, "")) || "section";
      const seen = slugCounts.get(base) ?? 0;
      slugCounts.set(base, seen + 1);
      const slug = escapeHtml(seen ? `${base}-${seen}` : base);
      return `<h${depth}${lineAttr(token)} data-slug="${slug}">${inner}<a class="md-anchor" href="#${slug}" aria-label="Copy link to this section"></a></h${depth}>\n`;
    },
    code(token) {
      const { text, lang } = token;
      const language = lang?.trim().split(/\s+/)[0] ?? "";
      if (language === "mermaid") {
        return `<div class="atelier-mermaid my-4 overflow-x-auto flex justify-center"${lineAttr(token)} data-mermaid="${encodeURIComponent(text)}"></div>`;
      }
      return `<div class="md-code"><pre${lineAttr(token)}><code data-lang="${escapeHtml(language.toLowerCase())}">${escapeHtml(
        text
      )}\n</code></pre><div class="md-code-bar">${
        language ? `<span>${escapeHtml(language)}</span>` : ""
      }<button type="button" class="md-copy" aria-label="Copy code">Copy</button></div></div>`;
    },
    blockquote(token) {
      const inner = this.parser.parse(token.tokens);
      const m = inner.match(/^<p[^>]*>\[!(\w+)\][+-]?[ \t]*([^\n<]*)(?:\n|<br>|(?=<\/p>))/);
      const tone = m && calloutTone(m[1]!);
      if (!m || !tone) return `<blockquote${lineAttr(token)}>\n${inner}</blockquote>\n`;
      const label = m[2]!.trim() || m[1]![0]!.toUpperCase() + m[1]!.slice(1).toLowerCase();
      const rest = `<p>${inner.slice(m[0].length)}`.replace(/^<p>\s*<\/p>\s*/, "");
      return `<div class="md-callout" data-tone="${tone}"${lineAttr(token)}><p class="md-callout-title">${label}</p>${rest}</div>\n`;
    },
    html({ text }) {
      return text.replace(/<\/?([a-z][^\s/>]*)[^<>]*>/gi, (tag, name: string) => (isHtmlTag(name) ? tag : escapeHtml(tag)));
    },
    checkbox({ checked }) {
      return `<input type="checkbox" class="md-task" data-task="${taskCount++}"${checked ? " checked" : ""}${
        options.interactiveTasks ? "" : " disabled"
      }> `;
    },
    link({ href, title, tokens }) {
      return linkTag(href, title, this.parser.parseInline(tokens));
    },
    image({ href, title, text }) {
      return `<img src="${escapeHtml(resolve(href))}" alt="${escapeHtml(text)}"${
        title ? ` title="${escapeHtml(title)}"` : ""
      } decoding="async">`;
    },
  },
});
markdown.use(markedFootnote());
markdown.use({
  hooks: {
    processAllTokens(tokens) {
      assignLines(tokens, 0);
      return tokens;
    },
  },
});
const plainRenderer = new Renderer();
markdown.use({
  renderer: {
    listitem(token) {
      // The stock renderer, but with our checkbox.
      plainRenderer.parser = this.parser;
      plainRenderer.checkbox = this.checkbox;
      return plainRenderer.listitem(token).replace("<li>", `<li${lineAttr(token)}>`);
    },
    table(token) {
      plainRenderer.parser = this.parser;
      const line = sourceLines.get(token);
      let row = 0;
      // Header, delimiter, then one source line per row.
      const table = plainRenderer
        .table(token)
        .replace(/<tr>/g, (tr) => (line ? `<tr data-line="${line + (row++ && row)}">` : tr));
      return `<div class="overflow-x-auto my-4">${table}</div>`;
    },
  },
});

/**
 * Renders GFM Markdown plus math, Mermaid placeholders, callouts, footnotes, `[[wikilinks]]`, and
 * frontmatter, then sanitizes it with DOMPurify so document content can never run script here.
 */
export function renderSafeMarkdown(src: string, opts: MarkdownOptions = {}): string {
  return DOMPurify.sanitize(renderUnsanitizedMarkdown(src, opts), {
    ADD_ATTR: ["aria-hidden", "style", "target"],
    ADD_DATA_URI_TAGS: ["a"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "style"],
  });
}

/** Exported for tests, which have no DOM to sanitize with. Never put this on a page. */
export function renderUnsanitizedMarkdown(src: string, opts: MarkdownOptions = {}): string {
  const shielded: string[] = [];
  const shield = (s: string) => `@@SHIELD_${shielded.push(s) - 1}@@`;
  const { properties, body } = splitFrontmatter(src);

  // Code must never be scanned for math: `$PATH`, `$1`.
  let text = body
    .replace(/^([ \t>]*)(```+|~~~+)[\s\S]*?(?:\n[ \t>]*\2[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))/gm, (m) => shield(m))
    .replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, (m) => shield(m));

  const math: string[] = [];
  /** How many lines each formula was longer than what stands in for it. */
  const mathLines: number[] = [];
  const stash = (html: string, source = "") => {
    mathLines.push(source.split("\n").length - 1);
    return `@@MATH_${math.push(html) - 1}@@`;
  };
  text = text.replace(DISPLAY_MATH, (source, inDollars?: string, inBrackets?: string) => {
    if (inBrackets && !isDisplayFormula(inBrackets)) return source;
    const [first, ...others] = (inDollars ?? inBrackets!).split("\n");
    const inQuote = others.length > 0 && others.every((it) => /^[ \t]*>/.test(it));
    const formula = [first, ...(inQuote ? others.map((it) => it.replace(/^[ \t>]+/, "")) : others)].join("\n");
    return stash(`<span class="md-math">${renderMath(formula.trim(), true)}</span>`, source);
  });
  text = text.replace(INLINE_MATH, (...match) => {
    const formula = inlineFormula(match as RegExpMatchArray);
    return formula === undefined ? match[0] : stash(renderMath(formula.trim(), false));
  });
  text = text.replace(/@@SHIELD_(\d+)@@/g, (_, i: string) => shielded[Number(i)] ?? "");

  options = opts;
  taskCount = 0;
  slugCounts = new Map();
  sourceLines = new WeakMap();
  parsedLines = text.split("\n");
  let line = src.replace(/\r\n/g, "\n").split("\n").length - body.split("\n").length;
  lineNumbers = parsedLines.map((it) => {
    const number = ++line;
    for (const [, i] of it.matchAll(/@@MATH_(\d+)@@/g)) line += mathLines[Number(i)] ?? 0;
    return number;
  });
  let html = markdown.parse(text) as string;
  html = html
    .replace(/@@MATH_(\d+)@@/g, (_, i: string) => math[Number(i)] ?? "")
    .replace(/(\s(?:src|href)=")(@project\/[^"]+)"/g, (_, attr: string, ref: string) => `${attr}${escapeHtml(resolve(ref))}"`);

  if (properties.length > 0) {
    html = `<dl class="md-props">${properties
      .map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`)
      .join("")}</dl>${html}`;
  }

  return html;
}

/**
 * Strictly sanitizes user-authored SVG markup so raw SVG artifacts never execute JS
 * in the Studio or Public Share origin.
 */
export function sanitizeSvg(rawSvg: string): string {
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed"],
    FORBID_ATTR: [
      "onload",
      "onerror",
      "onclick",
      "onmouseover",
      "onmousedown",
      "onmouseup",
      "onfocus",
      "onbegin",
      "onend",
    ],
  });
}
