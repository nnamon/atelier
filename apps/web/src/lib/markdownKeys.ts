import { indentLess, indentMore } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  countColumn,
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type Line,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import type { KeyBinding } from "@codemirror/view";

type Tree = ReturnType<typeof syntaxTree>;
type Part = ReturnType<Tree["resolveInner"]>;

const treeUpTo = (state: EditorState, pos: number): Tree => ensureSyntaxTree(state, pos, 200) ?? syntaxTree(state);

/** The innermost part of the text with one of these names that holds the whole range. */
function partAround(tree: Tree, names: string[], from: number, to: number, side: 1 | -1 = 1): Part | null {
  for (let part: Part | null = tree.resolveInner(from, side); part; part = part.parent) {
    if (names.includes(part.name) && part.to >= to) return part;
  }
  return null;
}

// -------------------- Lists --------------------

interface Item {
  /** Columns before its bullet or number. */
  indent: number;
  /** The column of its text, where everything that belongs to it has to start. */
  text: number;
  number?: number;
}

const spaceOf = (line: Line) => /^\s*/.exec(line.text)![0];

function itemOf(line: Line, { tabSize }: EditorState): Item | null {
  const [all, space, number, gap] = /^(\s*)(?:[-*+]|(\d{1,9})[.)])(\s+|$)/.exec(line.text) ?? [];
  if (all === undefined) return null;
  const text = countColumn(all, tabSize);
  return {
    indent: countColumn(space!, tabSize),
    // Text that starts further away is code in the item.
    text: gap && gap.length < 5 ? text : text - gap!.length + 1,
    number: number ? Number(number) : undefined,
  };
}

/** Puts a list item under the one before it, or takes it out of the one it is under, with everything that belongs to it. */
function moveItem(isDeeper: boolean): StateCommand {
  return (target) => {
    const { state, dispatch } = target;
    if (state.readOnly) return false;
    const { doc } = state;
    const { from, to } = state.selection.main;
    if (partAround(treeUpTo(state, to), ["FencedCode", "CodeBlock"], from, from)) {
      return (isDeeper ? indentMore : indentLess)(target);
    }
    // Outside of lists it does nothing, but the keyboard stays in the text, where somebody goes on typing.
    const first = doc.lineAt(from);
    const item = itemOf(first, state);
    if (!item) return true;

    let above: Item | null = null;
    /** The nearest of the least indented items between the two. */
    let child: Item | null = null;
    for (let n = first.number - 1; n > 0; n--) {
      const line = doc.line(n);
      const next = itemOf(line, state);
      if (!next && /^\S/.test(line.text)) break;
      if (!next) continue;
      if (next.indent < item.indent || (isDeeper && next.indent === item.indent)) {
        above = next;
        break;
      }
      if (!child || next.indent < child.indent) child = next;
    }
    if (isDeeper && above?.indent !== item.indent) return true;

    const indent = isDeeper ? Math.max(above!.text, child?.indent ?? 0) : (above?.indent ?? 0);
    const changes: ChangeSpec[] = [];
    for (let n = first.number; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (!line.text.trim()) continue;
      const space = spaceOf(line);
      const columns = countColumn(space, state.tabSize);
      if (line.from > to && columns <= item.indent) break;
      changes.push({
        from: line.from,
        to: line.from + space.length,
        insert: " ".repeat(Math.max(0, columns + indent - item.indent)),
      });
    }
    if (item.number !== undefined) {
      const before = isDeeper ? child : above;
      const at = first.from + spaceOf(first).length;
      const number = before ? (before.number ?? item.number - 1) + 1 : isDeeper ? 1 : item.number;
      changes.push({ from: at, to: at + String(item.number).length, insert: String(number) });
    }
    dispatch(state.update({ changes, userEvent: "input.indent", scrollIntoView: true }));
    return true;
  };
}

// -------------------- Bold and italic --------------------

/** What a line can start with that never belongs into bold or italic text. */
const LINE_START = /^\s*(?:(?:>|#{1,6}|[-*+](?: \[[ xX]\])?|\d{1,9}[.)])\s+)*/;

/** The words of each line in a range. Marks around spaces or across paragraphs would show up as asterisks. */
function wordsIn(state: EditorState, range: SelectionRange): Array<{ from: number; to: number }> {
  const words: Array<{ from: number; to: number }> = [];
  for (let pos = range.from; pos <= range.to; ) {
    const line = state.doc.lineAt(pos);
    const start = Math.max(range.from, line.from + LINE_START.exec(line.text)![0].length);
    const text = state.sliceDoc(start, Math.max(start, Math.min(range.to, line.to)));
    if (text.trim()) words.push({ from: start + text.search(/\S/), to: start + text.trimEnd().length });
    pos = line.to + 1;
  }
  return words;
}

/** The marks at both ends of bold or italic text. */
function marksOf(part: Part): [open: { from: number; to: number }, close: { from: number; to: number }] {
  const { firstChild: open, lastChild: close } = part;
  return [{ from: open!.from, to: open!.to }, { from: close!.from, to: close!.to }];
}

function toggleMarks(name: "StrongEmphasis" | "Emphasis", marks: string): StateCommand {
  const size = marks.length;

  /** Without a selection, it is about what gets typed next. */
  const toggleAt = (state: EditorState, tree: Tree, pos: number) => {
    const around = partAround(tree, [name], pos, pos);
    if (around) {
      const [open, close] = marksOf(around);
      if (pos === open.from) return { range: EditorSelection.cursor(open.to) };
      const isAtEnd = /^[*_]*$/.test(state.sliceDoc(pos, close.from));
      return isAtEnd ? { range: EditorSelection.cursor(close.to) } : null;
    }
    const before = partAround(tree, [name], pos, pos, -1);
    if (before) return { range: EditorSelection.cursor(marksOf(before)[1].from) };

    const stars = Math.min(
      /\**$/.exec(state.sliceDoc(Math.max(0, pos - 3), pos))![0].length,
      /^\**/.exec(state.sliceDoc(pos, pos + 3))![0].length
    );
    const isOn = size === 2 ? stars >= 2 : stars % 2 === 1;
    if (isOn) return { changes: { from: pos - size, to: pos + size }, range: EditorSelection.cursor(pos - size) };
    return { changes: { from: pos, insert: marks + marks }, range: EditorSelection.cursor(pos + size) };
  };

  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const tree = treeUpTo(state, state.selection.main.to);
    const spec = state.changeByRange((range) => {
      const word = range.empty ? state.wordAt(range.head) : null;
      const isInWord = word !== null && word.from < range.head && range.head < word.to;
      const typed = range.empty && !isInWord ? toggleAt(state, tree, range.head) : null;
      if (typed) return typed;

      const area = isInWord ? word : range;
      const words = wordsIn(state, area);
      const isOn = words.every(({ from, to }) => partAround(tree, [name], from, to));
      const changes: ChangeSpec[] = [];
      tree.iterate({
        from: area.from,
        to: area.to,
        enter: (part) => {
          const isTouched = part.from < area.to && part.to > area.from;
          if (isTouched && part.name === name) changes.push(...marksOf(part.node));
        },
      });
      if (!isOn) for (const { from, to } of words) changes.push({ from, insert: marks }, { from: to, insert: marks });

      const set = state.changes(changes);
      if (range.empty) return { changes: set, range: EditorSelection.cursor(set.mapPos(range.head, 1)) };
      const from = set.mapPos(words[0]?.from ?? range.from, 1);
      const to = Math.max(from, set.mapPos(words.at(-1)?.to ?? range.to, -1));
      return { changes: set, range: range.head < range.anchor ? EditorSelection.range(to, from) : EditorSelection.range(from, to) };
    });
    dispatch(state.update(spec, { userEvent: "input.format", scrollIntoView: true }));
    return true;
  };
}

/** Keys for writing Markdown. To be put before CodeMirror's own, which select a whole paragraph for italic. */
export const markdownKeys: KeyBinding[] = [
  { key: "Tab", run: moveItem(true), shift: moveItem(false) },
  { key: "Mod-b", run: toggleMarks("StrongEmphasis", "**") },
  { key: "Mod-i", run: toggleMarks("Emphasis", "*") },
];
