import { marked } from "marked";
import katex from "katex";
import DOMPurify from "dompurify";

/**
 * Splits a Markdown presentation deck on `---` horizontal rules, normalizing CRLF
 * and ignoring `---` lines inside fenced code blocks.
 */
export function splitMarkdownSlides(raw: string): string[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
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

/**
 * Renders GFM Markdown with currency-safe KaTeX math, mobile-scrollable tables,
 * Mermaid placeholders, and strict DOMPurify sanitization (zero host-origin XSS).
 */
export function renderSafeMarkdown(src: string): string {
  const shielded: string[] = [];
  const shield = (s: string) => {
    const idx = shielded.push(s) - 1;
    return `@@SHIELD_${idx}@@`;
  };

  // 1. Shield fenced code blocks first
  let text = src.replace(/\r\n/g, "\n").replace(/```[\s\S]*?```/g, (m) => shield(m));
  // 2. Shield inline code spans so `$PATH` or `$1` inside backticks is untouched
  text = text.replace(/`[^`\n]+`/g, (m) => shield(m));

  // 3. Block math $$...$$
  const mathBlocks: string[] = [];
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    const idx = mathBlocks.push(
      `<div class="my-4 overflow-x-auto py-2 px-3 border-l-2 border-[var(--fg)] bg-[var(--bg-subtle)]">${katex.renderToString(
        expr.trim(),
        { displayMode: true, throwOnError: false }
      )}</div>`
    ) - 1;
    return `@@MATH_${idx}@@`;
  });

  // 4. Inline math $...$ (currency-safe: no leading/trailing space inside $...$, not followed by digit)
  text = text.replace(
    /(?<![\\$\d])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g,
    (match, expr: string) => {
      // Avoid matching simple currency ranges like "$5 and $10"
      if (/^\d[\d,.\s]*(?:and|to|or|-)?\s*$/i.test(expr)) return match;
      const idx = mathBlocks.push(
        katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false })
      ) - 1;
      return `@@MATH_${idx}@@`;
    }
  );

  // Restore code fences/spans before marked parses Markdown
  text = text.replace(/@@SHIELD_(\d+)@@/g, (_, i: string) => shielded[Number(i)] ?? "");

  const renderer = new marked.Renderer();
  const origCode = renderer.code.bind(renderer);
  const origTable = renderer.table.bind(renderer);

  renderer.code = (token) => {
    if (token.lang === "mermaid") {
      return `<div class="atelier-mermaid my-4 overflow-x-auto flex justify-center" data-mermaid="${encodeURIComponent(token.text)}"></div>`;
    }
    return origCode(token);
  };

  renderer.table = (token) => {
    return `<div class="overflow-x-auto my-4">${origTable(token)}</div>`;
  };

  let rawHtml = marked.parse(text, { renderer, gfm: true, breaks: false }) as string;
  rawHtml = rawHtml.replace(/@@MATH_(\d+)@@/g, (_, i: string) => mathBlocks[Number(i)] ?? "");

  return DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ["data-mermaid", "aria-hidden", "style"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "style"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur"],
  });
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
