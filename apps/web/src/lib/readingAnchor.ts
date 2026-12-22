export interface ReadingAnchor {
  /** 1-based source line number in the Markdown document */
  line: number;
  /** Scroll fraction (0..1), the fallback when no block carries a line */
  ratio: number;
  /** Monotonic counter so restoring an anchor on a fresh mount always runs */
  nonce: number;
  /** How far into that line's block the viewport top sits (0..1), for paragraphs taller than the gap. */
  within?: number;
}

const LINE_BLOCKS = "article [data-line]";

/** Rendered block that starts at, or most closely before, a source line. */
export function blockForLine(root: ParentNode, line: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestLine = 0;
  for (const el of root.querySelectorAll<HTMLElement>(LINE_BLOCKS)) {
    const at = Number(el.dataset.line);
    // `>=` prefers the innermost block when a list item and its paragraph share a line.
    if (at <= line && at >= bestLine) {
      best = el;
      bestLine = at;
    }
  }
  return best;
}

/** Source line of the block crossing `probeY` (client coordinates), or the first one below it. */
export function anchorAt(root: ParentNode, probeY: number): { line: number; within: number } | null {
  let hit: { el: HTMLElement; rect: DOMRect } | null = null;
  for (const el of root.querySelectorAll<HTMLElement>(LINE_BLOCKS)) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= probeY + 4) continue;
    if (!hit || rect.top <= probeY + 4) hit = { el, rect };
    if (rect.top > probeY + 4) break;
  }
  if (!hit) return null;
  const { el, rect } = hit;
  let within = Math.min(1, Math.max(0, (probeY - rect.top) / rect.height));
  let line = Number(el.dataset.line);
  if (el.tagName === "PRE") {
    const rows = (el.textContent ?? "").replace(/\n$/, "").split("\n").length;
    const row = Math.min(rows - 1, Math.floor(within * rows));
    if (row > 0) line += row + 1; // the opening fence is a line too
    within = 0;
  }
  return { line, within };
}

/** Distance from the top of `root` content that puts an anchor's line at the viewport top. */
export function offsetWithin(el: HTMLElement, anchor: Pick<ReadingAnchor, "line" | "within">): number {
  const height = el.getBoundingClientRect().height;
  if (el.tagName === "PRE") {
    const rows = (el.textContent ?? "").replace(/\n$/, "").split("\n").length;
    const row = Math.min(rows - 1, Math.max(0, anchor.line - Number(el.dataset.line) - 1));
    return (row / rows) * height;
  }
  return Number(el.dataset.line) === anchor.line ? (anchor.within ?? 0) * height : 0;
}
