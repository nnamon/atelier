import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from "react";
import { loadKatex, MATH_PENDING, namesIn, renderSafeMarkdown, urlResolver, type MarkdownOptions, type Names } from "./markdown.js";

const isSame = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((it) => a[it] === b[it]);
};

/** Finds what an artifact's text names. The same function until that changes, because a document is rendered again for a new one. */
export function useUrlResolver(artifact: Parameters<typeof namesIn>[0] | null | undefined): MarkdownOptions["resolveUrl"] {
  const { files, entryFile, assets, projectFiles } = artifact ?? {};
  const last = useRef<{ names: Names; resolve: ReturnType<typeof urlResolver> } | null>(null);
  return useMemo(() => {
    if (!artifact) return undefined;
    const names = namesIn(artifact);
    const isKnown = last.current && isSame(last.current.names.texts, names.texts) && isSame(last.current.names.urls, names.urls);
    if (!isKnown) last.current = { names, resolve: urlResolver(names) };
    return last.current!.resolve;
  }, [files, entryFile, assets, projectFiles]);
}

/** Rendered, sanitized HTML; re-renders once KaTeX arrives if the document needed it. */
export function useRenderedMarkdown(content: string, opts: MarkdownOptions = {}): string {
  const { resolveUrl, linkBase, interactiveTasks, firstLine } = opts;
  const [mathReady, bump] = useReducer((n: number) => n + 1, 0);
  const html = useMemo(
    () => renderSafeMarkdown(content, { resolveUrl, linkBase, interactiveTasks, firstLine }),
    [content, resolveUrl, linkBase, interactiveTasks, firstLine, mathReady]
  );
  const pending = html.includes(MATH_PENDING);
  useEffect(() => {
    if (!pending) return;
    let live = true;
    loadKatex().then(
      () => live && bump(),
      () => {} // Offline or blocked: the raw TeX stays readable.
    );
    return () => {
      live = false;
    };
  }, [pending]);
  return html;
}

// -------------------- Syntax highlighting --------------------

type Highlighter = typeof import("highlight.js").default;
let highlighter: Highlighter | null = null;
let highlighterLoading: Promise<Highlighter> | null = null;

function loadHighlighter(): Promise<Highlighter> {
  highlighterLoading ??= Promise.all([
    import("highlight.js/lib/common"),
    import("highlight.js/lib/languages/dockerfile"),
  ]).then(([core, docker]) => {
    core.default.registerLanguage("dockerfile", docker.default);
    highlighter = core.default;
    return core.default;
  });
  return highlighterLoading;
}

const MAX_HIGHLIGHT_CHARS = 60_000;

function highlight(root: HTMLElement, hljs: Highlighter): void {
  for (const code of root.querySelectorAll<HTMLElement>("code[data-lang]:not([data-highlighted])")) {
    const lang = code.dataset.lang!;
    code.dataset.highlighted = "1";
    const text = code.textContent ?? "";
    if (!lang || !hljs.getLanguage(lang) || text.length > MAX_HIGHLIGHT_CHARS) continue;
    // hljs escapes its input, so this only ever adds <span class="hljs-…">.
    code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
  }
}

// -------------------- Mermaid --------------------

type Theme = "light" | "dark";
const diagramCache = new Map<string, string>();
let diagramId = 0;
let lastDrawing: Promise<unknown> = Promise.resolve();

/** A diagram that was drawn before. */
export const drawnMermaid = (code: string, theme: Theme): string | undefined => diagramCache.get(`${theme}:${code}`);

/** One after the other, because Mermaid has one theme for all that it is drawing. */
export function renderMermaid(code: string, theme: Theme): Promise<string> {
  const drawing = lastDrawing.then(() => drawnMermaid(code, theme) ?? drawMermaid(code, theme));
  lastDrawing = drawing.catch(() => {});
  return drawing;
}

async function drawMermaid(code: string, theme: Theme): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false,
    theme: theme === "dark" ? "dark" : "neutral",
    securityLevel: "strict",
    suppressErrorRendering: true,
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    // The stock dark theme boxes edge labels in light gray.
    themeVariables: theme === "dark" ? { edgeLabelBackground: "#000000" } : {},
  });
  const { svg } = await mermaid.render(`mmd-${++diagramId}`, code);
  if (diagramCache.size > 60) diagramCache.delete(diagramCache.keys().next().value!);
  diagramCache.set(`${theme}:${code}`, svg);
  return svg;
}

/** Shows a diagram in `el`, at first maybe in the colors of the other theme. */
export function showMermaid(el: HTMLElement, code: string, theme: Theme, isCurrent = () => true): void {
  const show = (svg: string, drawnFor: Theme) => {
    el.innerHTML = svg;
    el.dataset.drawn = drawnFor;
  };
  const ready = drawnMermaid(code, theme);
  if (ready) return show(ready, theme);
  const otherTheme = theme === "dark" ? "light" : "dark";
  const other = drawnMermaid(code, otherTheme);
  if (other) show(other, otherTheme);
  renderMermaid(code, theme).then(
    (svg) => {
      if (isCurrent()) show(svg, theme);
    },
    () => {
      if (!isCurrent()) return;
      const pre = document.createElement("pre");
      const codeEl = document.createElement("code");
      codeEl.textContent = code;
      pre.appendChild(codeEl);
      el.replaceChildren(pre);
    }
  );
}

/** Highlights code and draws diagrams inside freshly set Markdown HTML. Cached work applies before paint. */
export function useMarkdownEnhancements(
  rootRef: RefObject<HTMLElement | null>,
  html: string,
  theme: Theme
): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let live = true;

    if (root.querySelector('code[data-lang]:not([data-lang=""])')) {
      if (highlighter) highlight(root, highlighter);
      else loadHighlighter().then((hljs) => live && highlight(root, hljs), () => {});
    }

    for (const el of root.querySelectorAll<HTMLElement>(".atelier-mermaid")) {
      const code = decodeURIComponent(el.dataset.mermaid ?? "");
      if (code && el.dataset.drawn !== theme) showMermaid(el, code, theme, () => live);
    }
    return () => {
      live = false;
    };
  }, [rootRef, html, theme]);
}
