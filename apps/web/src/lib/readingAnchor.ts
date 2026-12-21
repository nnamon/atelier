export interface ReadingAnchor {
  /** 1-based source line number in the Markdown document */
  line: number;
  /** First ~72 chars of normalized visible text near the top of the viewport */
  snippet: string;
  /** Scroll fraction (0..1) used to disambiguate duplicate phrases and as fallback */
  ratio: number;
  /** Monotonic counter so restoring an anchor on a fresh mount always runs */
  nonce: number;
}

/**
 * Normalizes plain text or raw Markdown line for reliable cross-view matching
 * between rendered HTML DOM (Reading View) and raw Markdown source (Live Edit / Raw).
 */
export function normalizeForAnchorMatch(raw: string): string {
  return raw
    .replace(/```[a-zA-Z0-9_-]*/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*>\s?/, "")
    .replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/^\s*\d+\.\s+/, "")
    .replace(/[*_`~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Maps a rendered DOM text snippet + scroll fraction back to the exact 1-based source line
 * in a Markdown document (disambiguating repeated phrases via proximity to `ratio`).
 */
export function findBestSourceLine(markdown: string, snippet: string, ratio: number): number {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const total = Math.max(1, lines.length);
  const clampedRatio = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
  const approxLine = Math.max(1, Math.min(total, Math.round(clampedRatio * (total - 1)) + 1));

  const norm = normalizeForAnchorMatch(snippet);
  if (norm.length < 4) return approxLine;

  const needles = norm.length >= 24 ? [norm.slice(0, 56), norm.slice(0, 24)] : [norm];

  for (const needle of needles) {
    let bestLine = -1;
    let bestDist = Infinity;
    for (let i = 0; i < lines.length; i++) {
      const lineNorm = normalizeForAnchorMatch(lines[i] ?? "");
      if (lineNorm.length < 3) continue;
      if (lineNorm.includes(needle) || (lineNorm.length >= 12 && needle.includes(lineNorm))) {
        const lineNum = i + 1;
        const dist = Math.abs(lineNum - approxLine);
        if (dist < bestDist) {
          bestDist = dist;
          bestLine = lineNum;
        }
      }
    }
    if (bestLine !== -1) return bestLine;
  }

  return approxLine;
}

/**
 * Derives a searchable normalized snippet from a 1-based Markdown source line,
 * walking forward a few lines if the exact line is blank or a fence delimiter.
 */
export function snippetFromSourceLine(markdown: string, lineNum: number): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const start = Math.max(0, Math.min(lines.length - 1, lineNum - 1));
  for (let i = start; i < Math.min(lines.length, start + 6); i++) {
    const norm = normalizeForAnchorMatch(lines[i] ?? "");
    if (norm.length >= 4) return norm.slice(0, 72);
  }
  for (let i = start - 1; i >= Math.max(0, start - 4); i--) {
    const norm = normalizeForAnchorMatch(lines[i] ?? "");
    if (norm.length >= 4) return norm.slice(0, 72);
  }
  return "";
}

/**
 * Finds the rendered DOM block inside `<article>` that best matches a `ReadingAnchor`,
 * disambiguating duplicate headings/paragraphs by proximity to `anchor.ratio * scrollHeight`.
 */
export function findBestDomBlock(
  blocks: HTMLElement[],
  markdown: string,
  anchor: Pick<ReadingAnchor, "line" | "snippet" | "ratio">,
  scroller: HTMLElement
): HTMLElement | null {
  if (blocks.length === 0) return null;

  const rawSnippet =
    normalizeForAnchorMatch(anchor.snippet).length >= 4
      ? anchor.snippet
      : snippetFromSourceLine(markdown, anchor.line);
  const norm = normalizeForAnchorMatch(rawSnippet);
  if (norm.length < 4) return null;

  const scrollerRect = scroller.getBoundingClientRect();
  const targetY =
    Math.min(1, Math.max(0, Number.isFinite(anchor.ratio) ? anchor.ratio : 0)) *
    Math.max(1, scroller.scrollHeight);

  const needles = norm.length >= 24 ? [norm.slice(0, 56), norm.slice(0, 24)] : [norm];

  for (const needle of needles) {
    let bestEl: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const el of blocks) {
      const txt = normalizeForAnchorMatch(el.textContent ?? "");
      if (txt.length < 3) continue;
      if (txt.includes(needle) || (txt.length >= 12 && needle.includes(txt))) {
        const docY = el.getBoundingClientRect().top - scrollerRect.top + scroller.scrollTop;
        const dist = Math.abs(docY - targetY);
        if (dist < bestDist) {
          bestDist = dist;
          bestEl = el;
        }
      }
    }
    if (bestEl) return bestEl;
  }

  return null;
}
