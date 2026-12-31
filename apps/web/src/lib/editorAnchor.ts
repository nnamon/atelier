import type { Text } from "@codemirror/state";
import type { BlockInfo } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
import { firstOf, type ReadingPlace } from "./readingAnchor.js";

/** Rows of the rendered table a block shows, empty for anything else or when it is not drawn yet. */
function tableRows(view: EditorView, block: BlockInfo): HTMLElement[] {
  const middle = view.documentTop + block.top + block.height / 2;
  for (const table of view.contentDOM.querySelectorAll("table")) {
    const rect = table.getBoundingClientRect();
    if (rect.top <= middle && rect.bottom >= middle) return [...table.querySelectorAll("tr")];
  }
  return [];
}

/** Makes words comparable, whether they come from a document or from its source with all its marks. */
const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");

/** The line a place is on. Another version of the text can have more or fewer lines above it. */
function lineOf(doc: Text, { line, lines, start = line, text = "" }: ReadingPlace): number {
  const words = lines === doc.lines ? "" : lettersOf(text);
  for (let by = 0; words && by < doc.lines; by++) {
    for (const n of [start - by, start + by]) {
      if (n >= 1 && n <= doc.lines && lettersOf(doc.line(n).text).startsWith(words)) return n + line - start;
    }
  }
  return line;
}

/** Source line at `margin` px below the top of an editor, skipping blank lines so it maps to real content. */
function captureEditorAnchor(view: EditorView, margin: number): ReadingPlace {
  const { doc } = view.state;
  const scroller = view.scrollDOM;
  const probe = scroller.getBoundingClientRect().top + margin;
  const y = probe - view.documentTop;
  const ratio = Math.min(1, scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight));
  const at = (line: number, within = 0): ReadingPlace => {
    // Without the mark for a heading, a list, or a quote, it reads as it does in the document.
    const text = firstOf(doc.line(line).text.replace(/^[#>*+\-\s]+/, ""));
    return { line, lines: doc.lines, within, ratio, start: line, text };
  };
  const block = view.lineBlockAtHeight(Math.max(0, y));
  const first = doc.lineAt(block.from).number;
  const count = doc.lineAt(block.to).number - first + 1;
  const within = Math.min(1, Math.max(0, (y - block.top) / Math.max(1, block.height)));

  // A rendered table or diagram is one block over many lines.
  if (count > 1) {
    const row = tableRows(view, block).findIndex((tr) => tr.getBoundingClientRect().bottom > probe + 4);
    // Row 0 is the header; the delimiter line under it is not drawn.
    if (row >= 0) return at(first + row + (row > 0 ? 1 : 0));
    return at(first + Math.min(count - 1, Math.floor(within * count)));
  }
  for (let line = first; line <= Math.min(doc.lines, first + 5); line++) {
    if (doc.line(line).text.trim()) return at(line, line === first ? within : 0);
  }
  return at(first, within);
}

/** Puts an anchor's line back `margin` px below the top of an editor. */
function scrollEditorToAnchor(view: EditorView, anchor: ReadingPlace, margin: number): void {
  const { doc } = view.state;
  const line = Math.min(Math.max(1, lineOf(doc, anchor)), doc.lines);
  const block = view.lineBlockAt(doc.line(line).from);
  const row = line - doc.lineAt(block.from).number;
  let into = Math.max(0, anchor.within ?? 0) * block.height;
  if (row > 0) {
    const tr = tableRows(view, block)[row - 1];
    into = tr ? tr.getBoundingClientRect().top - view.documentTop - block.top : 0;
  }
  // CodeMirror adds this by itself.
  const covered = Math.max(0, ...view.state.facet(EditorView.scrollMargins).map((of) => of(view)?.top ?? 0));
  view.dispatch({ effects: EditorView.scrollIntoView(block.from, { y: "start", yMargin: margin - covered - into }) });
}

const INPUTS = ["wheel", "touchstart", "pointerdown", "keydown"];

export interface EditorPlace {
  capture(): ReadingPlace;
  /** Goes to a line, or a position in the text, instead. */
  goTo(to: { line: number } | { position: number }): void;
  release(): void;
}

/**
 * Opens an editor at a place in its text, `margin` px below its top. That stays the place somebody is at until they scroll,
 * so that going back and forth between two views of a text ends exactly where it began.
 */
export function openEditorAt(
  view: EditorView,
  place: ReadingPlace | undefined,
  margin: number,
  onJump: () => void
): EditorPlace {
  const { scrollDOM: scroller } = view;
  /** How far it was scrolled when somebody first did something. */
  let topAtStart: number | null = null;
  const start = () => void (topAtStart ??= scroller.scrollTop);
  for (const type of INPUTS) window.addEventListener(type, start, { capture: true, passive: true });

  const jump = () => {
    if (!place || topAtStart !== null) return;
    onJump();
    scrollEditorToAnchor(view, place, margin);
  };
  // Heights are estimates until lines, tables and diagrams were drawn, so the first jump can miss.
  const frame = requestAnimationFrame(jump);
  const timers = [setTimeout(jump, 120), setTimeout(jump, 280)];

  return {
    capture() {
      const isStill = topAtStart === null || topAtStart === scroller.scrollTop;
      return place && isStill ? place : captureEditorAnchor(view, margin);
    },
    goTo(to) {
      start();
      const { doc } = view.state;
      const position = "position" in to ? to.position : doc.line(Math.min(Math.max(1, to.line), doc.lines)).from;
      view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });
    },
    release() {
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      for (const type of INPUTS) window.removeEventListener(type, start, true);
    },
  };
}
