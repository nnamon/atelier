import { useEffect, useLayoutEffect, useMemo, useReducer, type RefObject } from "react";
import { loadKatex, MATH_PENDING, renderSafeMarkdown, type MarkdownOptions } from "./markdown.js";

/** Rendered, sanitized HTML; re-renders once KaTeX arrives if the document needed it. */
export function useRenderedMarkdown(content: string, opts: MarkdownOptions = {}): string {
  const { resolveUrl, linkBase, interactiveTasks } = opts;
  const [mathReady, bump] = useReducer((n: number) => n + 1, 0);
  const html = useMemo(
    () => renderSafeMarkdown(content, { resolveUrl, linkBase, interactiveTasks }),
    [content, resolveUrl, linkBase, interactiveTasks, mathReady]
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

const diagramCache = new Map<string, string>();
let diagramId = 0;

export async function renderMermaid(code: string, theme: "light" | "dark"): Promise<string> {
  const key = `${theme}:${code}`;
  const cached = diagramCache.get(key);
  if (cached) return cached;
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
  diagramCache.set(key, svg);
  return svg;
}

/** Highlights code and draws diagrams inside freshly set Markdown HTML. Cached work applies before paint. */
export function useMarkdownEnhancements(
  rootRef: RefObject<HTMLElement | null>,
  html: string,
  theme: "light" | "dark"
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
      if (!code || el.dataset.drawn === theme) continue;
      const draw = (svg: string) => {
        el.innerHTML = svg;
        el.dataset.drawn = theme;
      };
      const cached = diagramCache.get(`${theme}:${code}`);
      if (cached) {
        draw(cached);
        continue;
      }
      renderMermaid(code, theme).then(
        (svg) => {
          if (live) draw(svg);
        },
        () => {
          if (!live) return;
          const pre = document.createElement("pre");
          const codeEl = document.createElement("code");
          codeEl.textContent = code;
          pre.appendChild(codeEl);
          el.replaceChildren(pre);
        }
      );
    }
    return () => {
      live = false;
    };
  }, [rootRef, html, theme]);
}
