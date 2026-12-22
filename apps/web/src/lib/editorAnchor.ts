import type { BlockInfo } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
import type { ReadingAnchor } from "./readingAnchor.js";

/** Rows of the rendered table a block shows, empty for anything else or when it is not drawn yet. */
function tableRows(view: EditorView, block: BlockInfo): HTMLElement[] {
  const middle = view.documentTop + block.top + block.height / 2;
  for (const table of view.contentDOM.querySelectorAll("table")) {
    const rect = table.getBoundingClientRect();
    if (rect.top <= middle && rect.bottom >= middle) return [...table.querySelectorAll("tr")];
  }
  return [];
}

/** Source line at `margin` px below the top of an editor, skipping blank lines so it maps to real content. */
export function captureEditorAnchor(view: EditorView, margin: number): Omit<ReadingAnchor, "nonce"> {
  const { doc } = view.state;
  const scroller = view.scrollDOM;
  const probe = scroller.getBoundingClientRect().top + margin;
  const y = probe - view.documentTop;
  const ratio = Math.min(1, scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight));
  const block = view.lineBlockAtHeight(Math.max(0, y));
  const first = doc.lineAt(block.from).number;
  const count = doc.lineAt(block.to).number - first + 1;
  const within = Math.min(1, Math.max(0, (y - block.top) / Math.max(1, block.height)));

  // A rendered table or diagram is one block over many lines.
  if (count > 1) {
    const row = tableRows(view, block).findIndex((tr) => tr.getBoundingClientRect().bottom > probe + 4);
    // Row 0 is the header; the delimiter line under it is not drawn.
    if (row >= 0) return { line: first + row + (row > 0 ? 1 : 0), within: 0, ratio };
    return { line: first + Math.min(count - 1, Math.floor(within * count)), within: 0, ratio };
  }
  for (let line = first; line <= Math.min(doc.lines, first + 5); line++) {
    if (doc.line(line).text.trim()) return { line, within: line === first ? within : 0, ratio };
  }
  return { line: first, within, ratio };
}

/** Puts an anchor's line back `margin` px below the top of an editor. */
export function scrollEditorToAnchor(view: EditorView, anchor: ReadingAnchor, margin: number): void {
  const { doc } = view.state;
  const line = Math.min(Math.max(1, anchor.line), doc.lines);
  const block = view.lineBlockAt(doc.line(line).from);
  const row = line - doc.lineAt(block.from).number;
  let into = (anchor.within ?? 0) * block.height;
  if (row > 0) {
    const tr = tableRows(view, block)[row - 1];
    into = tr ? tr.getBoundingClientRect().top - view.documentTop - block.top : 0;
  }
  view.dispatch({ effects: EditorView.scrollIntoView(block.from, { y: "start", yMargin: margin - into }) });
}
