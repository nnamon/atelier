/** Where somebody is in a document. */
export interface ReadingPlace {
  /** 1-based source line number in the Markdown document */
  line: number;
  /** How many lines the document has. */
  lines: number;
  /** Scroll fraction (0..1), the fallback when no block carries a line */
  ratio: number;
  /** How much of that line's block is above the reading line. Less than 0 when there is a gap above the block. */
  within?: number;
  /** The line the block starts on, and its first words: they find it when lines were added above it since. */
  start?: number;
  text?: string;
}

/** A place to go to. */
export interface ReadingAnchor extends ReadingPlace {
  /** Monotonic counter so restoring an anchor on a fresh mount always runs */
  nonce: number;
}

const LINE_BLOCKS = "article [data-line]";

const WORDS_LENGTH = 80;
export const firstOf = (text: string) => text.slice(0, WORDS_LENGTH).trim();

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

/** The first words of a block, without the comment and presence pills other code appends to it. */
function firstWords(block: Element): string {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let text = "";
  while (text.length < WORDS_LENGTH && walker.nextNode()) {
    const { parentElement, nodeValue } = walker.currentNode;
    if (!parentElement!.closest("[data-atelier-pin], [data-md-presence-pill]")) text += nodeValue;
  }
  return firstOf(text);
}

/** The block with these first words, or of several the one closest to a line. */
function blockWithText(root: ParentNode, text: string, line: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestGap = Infinity;
  for (const el of root.querySelectorAll<HTMLElement>(LINE_BLOCKS)) {
    const gap = Math.abs(Number(el.dataset.line) - line);
    if (gap > bestGap || firstWords(el) !== text) continue;
    best = el;
    bestGap = gap;
  }
  return best;
}

/** The block a place is in, and the place's line as it is numbered now. */
export function findAnchor(root: ParentNode, anchor: ReadingPlace): { block: HTMLElement | null; line: number } {
  const { line, start = line, text } = anchor;
  const same = text ? blockWithText(root, text, start) : null;
  if (same) return { block: same, line: line + Number(same.dataset.line) - start };
  return { block: blockForLine(root, line), line };
}

interface Passage {
  el: HTMLElement;
  text: string;
  line: number;
  top: number;
}

/** The blocks between two heights on the screen. Those that start there come first: they tell more exactly where it is. */
export function passagesBetween(root: ParentNode, top: number, bottom: number): Passage[] {
  const starting: Passage[] = [];
  const crossing: Passage[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(LINE_BLOCKS)) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= top) continue;
    if (rect.top >= bottom) break;
    const passage = { el, text: firstWords(el), line: Number(el.dataset.line), top: rect.top };
    (rect.top >= top ? starting : crossing).push(passage);
  }
  return [...starting.slice(0, 12), ...crossing.reverse()];
}

/** How far the first of these passages that still exists has moved since. */
export function shiftOf(root: ParentNode, passages: Passage[]): number {
  for (const { el, text, line, top } of passages) {
    const now = el.isConnected ? el : text ? blockWithText(root, text, line) : null;
    if (now) return now.getBoundingClientRect().top - top;
  }
  return 0;
}

/** Source line of the block crossing `probeY` (client coordinates), or the first one below it. */
export function anchorAt(root: ParentNode, probeY: number): Omit<ReadingPlace, "lines" | "ratio"> | null {
  let hit: { el: HTMLElement; rect: DOMRect } | null = null;
  for (const el of root.querySelectorAll<HTMLElement>(LINE_BLOCKS)) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= probeY + 4) continue;
    if (!hit || rect.top <= probeY + 4) hit = { el, rect };
    if (rect.top > probeY + 4) break;
  }
  if (!hit) return null;
  const { el, rect } = hit;
  const within = Math.min(1, (probeY - rect.top) / rect.height);
  const place = { line: Number(el.dataset.line), within, start: Number(el.dataset.line), text: firstWords(el) };
  if (el.tagName !== "PRE" || within < 0) return place;
  const rows = rowsOf(el);
  const row = Math.min(rows - 1, Math.floor(within * rows));
  // The opening fence is a line too.
  return { ...place, line: place.start + row + 1, within: within * rows - row };
}

const rowsOf = (code: HTMLElement) => (code.textContent ?? "").replace(/\n$/, "").split("\n").length;

/** How far below the top of a block a place in it is. */
export function offsetWithin(el: HTMLElement, { line, within = 0 }: Pick<ReadingPlace, "line" | "within">): number {
  const { height } = el.getBoundingClientRect();
  const row = line - Number(el.dataset.line) - 1;
  if (row < 0) return within * height;
  if (el.tagName !== "PRE") return 0;
  const rows = rowsOf(el);
  return ((Math.min(rows - 1, row) + within) / rows) * height;
}
