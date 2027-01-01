import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import katex from "katex";
import DOMPurify from "dompurify";
import { isMac, MOD } from "./format.js";
import { isHtmlTag } from "./htmlTags.js";
import { calloutTone, INLINE_MATH, inlineFormula, renderSafeMarkdown, slugifyHeading, WIKILINK } from "./markdown.js";
import { pathHere } from "./ownAddress.js";
import {
  blockPreview,
  editAt,
  isOpenForEditing,
  overviewOf,
  previewContext,
  resolveUrlFacet,
  selectingWithMouse,
} from "./blockPreview.js";

/** Markdown as the Reading view understands it. */
const language = markdown({ extensions: [GFM] });

type Tree = ReturnType<typeof syntaxTree>;
type Part = ReturnType<Tree["resolveInner"]>;

// -------------------- What stands in for source text --------------------

const BULLET = "•";

/** The bullet or number of a list item, in a column of its own. */
class ItemMark extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }
  override eq(other: ItemMark) {
    return this.text === other.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = this.text === BULLET ? "obs-mark is-bullet" : "obs-mark";
    span.textContent = this.text;
    return span;
  }
}

class TaskMark extends WidgetType {
  constructor(
    private readonly isDone: boolean,
    private readonly pos: number
  ) {
    super();
  }
  override eq(other: TaskMark) {
    return this.isDone === other.isDone && this.pos === other.pos;
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "obs-mark is-task";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.isDone;
    box.className = "obs-checkbox";
    box.addEventListener("click", (e) => view.state.readOnly && e.preventDefault());
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.isDone ? " " : "x" } });
    });
    span.append(box);
    return span;
  }
}

class Rule extends WidgetType {
  override eq() {
    return true;
  }
  toDOM(): HTMLElement {
    const rule = document.createElement("div");
    rule.className = "obs-hr";
    return rule;
  }
}

/** A character written as `&nbsp;`, or a `<br>`. */
class Character extends WidgetType {
  constructor(private readonly html: string) {
    super();
  }
  override eq(other: Character) {
    return this.html === other.html;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.innerHTML = this.html;
    return span;
  }
}

class CalloutTitle extends WidgetType {
  constructor(private readonly title: string) {
    super();
  }
  override eq(other: CalloutTitle) {
    return this.title === other.title;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "obs-callout-title";
    span.textContent = this.title;
    return span;
  }
}

class Formula extends WidgetType {
  constructor(
    private readonly expr: string,
    private readonly pos: number
  ) {
    super();
  }
  override eq(other: Formula) {
    return this.expr === other.expr;
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "obs-inline-math";
    const html = katex.renderToString(this.expr, { displayMode: false, throwOnError: false });
    span.innerHTML = DOMPurify.sanitize(html, { ADD_ATTR: ["aria-hidden", "style"] });
    span.addEventListener("mousedown", (e) => editAt(view, span, this.pos, e));
    return span;
  }
}

class Picture extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
    private readonly pos: number
  ) {
    super();
  }
  override eq(other: Picture) {
    return this.src === other.src && this.alt === other.alt;
  }
  toDOM(view: EditorView): HTMLElement {
    const img = document.createElement("img");
    img.className = "obs-picture";
    img.draggable = false;
    img.alt = this.alt;
    img.addEventListener("mousedown", (e) => editAt(view, img, this.pos, e));
    img.src = this.src;
    return img;
  }
}

// -------------------- Which source text is shown how --------------------

const HEADING = /^(?:ATX|Setext)Heading(\d)$/;
const CALLOUT = /^\s*>\s*(\[!(\w+)\][+-]?[ \t]*)(.*)$/;
const FOOTNOTE = /^\[\^[^\]\s]+\]$/;
/** HTML tags that can be shown as what they mean, with the text between them. */
const TEXT_TAGS = /^<(b|strong|i|em|u|s|del|ins|mark|small|sub|sup|kbd|code)>$/i;
const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock"]);

function isInCode(tree: Tree, pos: number): boolean {
  for (let part: Part | null = tree.resolveInner(pos, 1); part; part = part.parent) if (CODE.has(part.name)) return true;
  return false;
}

/**
 * Shows source text as what it means: `**bold**` as bold text without the asterisks. Around the cursor everything stays as
 * it is written, or nobody could change it.
 */
export function buildPreview(state: EditorState, ranges: ReadonlyArray<{ from: number; to: number }>): DecorationSet {
  const { doc } = state;
  const { blocks, references, propertiesEnd } = overviewOf(state);
  const resolveUrl = state.facet(resolveUrlFacet);
  const isOpen = (from: number, to: number) => isOpenForEditing(state, from, to);

  const decorations: Array<Range<Decoration>> = [];
  // A part that reaches over a gap between two visible ranges comes up twice.
  const known = new Set<string>();
  const add = (kind: string, decoration: Decoration, from: number, to = from) => {
    const key = `${kind}:${from}:${to}`;
    if (!known.has(key)) decorations.push(decoration.range(from, to));
    known.add(key);
  };
  const style = (className: string, from: number, to: number, spec: { tagName?: string; attributes?: Record<string, string> } = {}) => {
    if (from < to) add(className, Decoration.mark({ class: className, ...spec }), from, to);
  };
  /** Line ends always stay: only a whole block may take them away. */
  const replace = (from: number, to: number, widget?: WidgetType) => {
    for (let pos = from; pos < to; ) {
      const line = doc.lineAt(pos);
      const end = Math.min(to, line.to);
      if (pos < end) add("replace", Decoration.replace(pos === from && widget ? { widget } : {}), pos, end);
      pos = line.to + 1;
    }
  };
  /** Marks like `**`, seen only while somebody is at them. */
  const marks = (open: boolean, from: number, to: number) => (open ? style("obs-syntax", from, to) : replace(from, to));

  for (const range of ranges) {
    const tree = ensureSyntaxTree(state, range.to, 50) ?? syntaxTree(state);

    const lines = (from: number, to: number, spec: { class: string; attributes?: Record<string, string> }) => {
      for (let pos = Math.max(from, range.from); pos <= Math.min(to, range.to); ) {
        const line = doc.lineAt(pos);
        add(spec.class, Decoration.line(spec), line.from);
        pos = line.to + 1;
      }
    };
    const link = (href: string) => ({ attributes: { "data-href": href, title: `${MOD === "⌘" ? "⌘+" : MOD}click to open` } });
    /** Text between two marks. */
    const between = (part: Part, className: string, spec?: Parameters<typeof style>[3]) => {
      const { firstChild: first, lastChild: last } = part;
      if (!first || !last || first.to > last.from) return;
      const open = isOpen(part.from, part.to);
      marks(open, first.from, first.to);
      style(className, first.to, last.from, spec);
      marks(open, last.from, last.to);
    };

    /** What is not Markdown, or is shown as a whole. */
    const taken: Array<{ from: number; to: number }> = [];
    const take = (from: number, to: number) => void taken.push({ from, to });
    const isTaken = (from: number, to: number) =>
      taken.some((it) => {
        const isAround = from <= it.from && to >= it.to && to - from > it.to - it.from;
        return from < it.to && to > it.from && !isAround;
      });
    for (const { type, from, to } of blocks) {
      const isShown = type !== "code" && !isOpen(from, to);
      if (isShown || type === "math") take(from, to);
      if (!isShown && type === "math") lines(from, to, { class: "obs-code-line" });
    }
    if (propertiesEnd > range.from) {
      take(0, propertiesEnd);
      lines(0, propertiesEnd, { class: "obs-code-line" });
    }
    const visible = state.sliceDoc(range.from, range.to);
    for (const [pattern, show] of [
      [WIKILINK, showWikilink],
      [INLINE_MATH, showFormula],
    ] as const) {
      for (const match of visible.matchAll(pattern)) {
        const from = range.from + match.index;
        const to = from + match[0].length;
        if (isTaken(from, to) || isInCode(tree, from)) continue;
        if (show(match, from, to)) take(from, to);
      }
    }
    function showWikilink([all, slug, hash, label]: RegExpMatchArray, from: number, to: number): boolean {
      const text = from + 2 + (label ? slug!.length + (hash?.length ?? 0) + 1 : 0);
      const open = isOpen(from, to);
      marks(open, from, text);
      const section = hash ? `#${slugifyHeading(hash.slice(1))}` : "";
      style("obs-link", text, from + all!.length - 2, link(`/a/${slug!.toLowerCase()}${section}`));
      marks(open, to - 2, to);
      return true;
    }
    function showFormula(match: RegExpMatchArray, from: number, to: number): boolean {
      const formula = inlineFormula(match);
      if (formula === undefined) return false;
      if (!isOpen(from, to)) replace(from, to, new Formula(formula, from));
      return true;
    }

    /** How deep in a list each line is, and where its text starts. */
    const items = new Map<number, { depth: number; text: number; isFirst: boolean }>();

    const showItem = (item: Part) => {
      const mark = item.getChild("ListMark");
      if (!mark) return;
      const line = doc.lineAt(mark.from);
      const before = line.text.slice(0, mark.from - line.from);
      // In `- - text` there is the mark of another item before it.
      const start = /[^\s>]/.test(before) ? mark.from : line.from + /^(?:\s*>\s?)*/.exec(before)![0].length;
      const task = item.getChild("Task");
      const box = task?.getChild("TaskMarker");
      const isDone = box !== undefined && box !== null && doc.sliceString(box.from + 1, box.from + 2) !== " ";
      const end = box ? box.to : mark.to;
      const gap = /\s/.test(doc.sliceString(end, end + 1)) ? 1 : 0;
      let depth = 0;
      for (let part: Part | null = item; part; part = part.parent) if (part.name === "ListItem") depth++;

      const text = mark.to + 1 - line.from;
      for (let pos = Math.max(line.from, range.from); pos <= Math.min(item.to, range.to); ) {
        const next = doc.lineAt(pos);
        items.set(next.from, { depth, text, isFirst: next.from === line.from });
        pos = next.to + 1;
      }
      if (isOpen(start, end)) return style("obs-syntax", mark.from, end);
      const isNumbered = item.parent?.name === "OrderedList";
      const widget = box
        ? new TaskMark(isDone, box.from)
        : new ItemMark(isNumbered ? doc.sliceString(mark.from, mark.to) : BULLET);
      replace(start, end + gap, widget);
      if (isDone) style("obs-task-done", end + gap, task!.to);
    };

    const showLink = (part: Part): boolean => {
      const brackets = part.getChildren("LinkMark");
      if (brackets.length < 2) return true;
      const source = doc.sliceString(part.from, part.to);
      const open = isOpen(part.from, part.to);
      const [text, after] = [brackets[0]!.to, brackets[1]!.from];
      if (part.name === "Link" && FOOTNOTE.test(source)) {
        marks(open, part.from, text + 1);
        style("obs-footnote", text + 1, after);
        marks(open, after, part.to);
        return false;
      }
      const label = part.getChild("LinkLabel");
      const name = label && label.to - label.from > 2 ? doc.sliceString(label.from + 1, label.to - 1) : doc.sliceString(text, after);
      const address = part.getChild("URL");
      const href = address ? doc.sliceString(address.from, address.to).replace(/^<(.*)>$/, "$1") : references.get(name.toLowerCase());
      if (href === undefined) return true;

      if (part.name === "Image") {
        if (open) style("obs-syntax", part.from, part.to);
        const picture = new Picture(resolveUrl(href) ?? pathHere(href) ?? href, doc.sliceString(text, after), part.from);
        if (open) add("picture", Decoration.widget({ widget: picture, side: 1 }), part.to);
        else replace(part.from, part.to, picture);
        return false;
      }
      marks(open, part.from, text);
      style("obs-link", text, after, link(href));
      marks(open, after, part.to);
      return true;
    };

    const showTag = (part: Part): void => {
      const source = doc.sliceString(part.from, part.to);
      const name = /^<\/?([a-z][^\s/>]*)/i.exec(source)?.[1];
      if (name && !isHtmlTag(name)) return;
      if (/^<br\s*\/?>$/i.test(source)) {
        if (isOpen(part.from, part.to)) style("obs-syntax", part.from, part.to);
        else replace(part.from, part.to, new Character("<br>"));
        return;
      }
      const tag = TEXT_TAGS.exec(source)?.[1]!.toLowerCase();
      let close: Part | null = tag ? part.nextSibling : null;
      while (close && !(close.name === "HTMLTag" && doc.sliceString(close.from, close.to).toLowerCase() === `</${tag}>`)) close = close.nextSibling;
      if (!close) {
        // The other half of a pair is dealt with already.
        if (!known.has(`replace:${part.from}:${part.to}`)) style("obs-syntax", part.from, part.to);
        return;
      }
      const open = isOpen(part.from, close.to);
      marks(open, part.from, part.to);
      style("obs-tag", part.to, close.from, { tagName: tag });
      marks(open, close.from, close.to);
    };

    tree.iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        const { name, from, to } = ref;
        if (isTaken(from, to)) return false;
        const level = Number(HEADING.exec(name)?.[1]);
        if (level) return lines(from, to, { class: level > 4 ? "obs-h4 obs-h5" : `obs-h${level}` });

        switch (name) {
          case "HeaderMark": {
            const heading = ref.node.parent!;
            const open = isOpen(doc.lineAt(heading.from).from, doc.lineAt(heading.to).to);
            const gap = /^[ \t]*/.exec(doc.sliceString(to, doc.lineAt(to).to))![0].length;
            return marks(open, from, to + gap);
          }
          case "Blockquote": {
            if (ref.node.parent?.name === "Blockquote") return lines(from, to, { class: "obs-quote-inner" });
            const first = doc.lineAt(from);
            const [, tag, kind, title] = CALLOUT.exec(first.text) ?? [];
            const tone = kind && calloutTone(kind);
            if (!tone) return lines(from, to, { class: "obs-quote" });
            lines(from, to, { class: "obs-quote", attributes: { "data-tone": tone } });
            const at = first.from + first.text.indexOf(tag!);
            take(at, at + tag!.length);
            const open = isOpen(first.from, first.to);
            if (open) style("obs-syntax", at, at + tag!.length);
            else replace(at, at + tag!.length, title ? undefined : new CalloutTitle(kind[0]!.toUpperCase() + kind.slice(1).toLowerCase()));
            return style("obs-callout-title", at + tag!.length, first.to);
          }
          case "QuoteMark": {
            const line = doc.lineAt(from);
            return marks(isOpen(line.from, line.to), from, to + (doc.sliceString(to, to + 1) === " " ? 1 : 0));
          }
          case "HorizontalRule": {
            if (isOpen(from, to)) return style("obs-syntax", from, to);
            return replace(from, to, new Rule());
          }
          case "ListItem":
            return showItem(ref.node);
          case "FencedCode": {
            lines(from, to, { class: "obs-code-line" });
            const fences = ref.node.getChildren("CodeMark");
            for (const { from: at } of [fences[0], fences.length > 1 ? fences.at(-1) : undefined].filter((it) => it !== undefined)) {
              lines(at, at, { class: "obs-code-fence" });
            }
            return false;
          }
          case "CodeBlock":
            lines(from, to, { class: "obs-code-line" });
            return false;
          case "StrongEmphasis":
            return between(ref.node, "obs-bold");
          case "Emphasis":
            return between(ref.node, "obs-italic");
          case "Strikethrough":
            return between(ref.node, "obs-strike");
          case "InlineCode":
            between(ref.node, "obs-inline-code");
            return false;
          case "Link":
          case "Image":
            return showLink(ref.node);
          case "Autolink": {
            const address = ref.node.getChild("URL");
            if (address) between(ref.node, "obs-link", link(doc.sliceString(address.from, address.to)));
            return false;
          }
          case "URL":
            return style("obs-link", from, to, link(doc.sliceString(from, to)));
          case "Escape":
            return isOpen(from, to) ? undefined : replace(from, from + 1);
          case "HardBreak":
            return doc.sliceString(from, from + 1) === "\\" ? marks(isOpen(from, from + 1), from, from + 1) : undefined;
          case "Entity":
            return isOpen(from, to) ? undefined : replace(from, to, new Character(doc.sliceString(from, to)));
          case "HTMLTag":
            return showTag(ref.node);
          case "LinkReference":
          case "HTMLBlock":
          case "CommentBlock":
          case "Comment":
          case "TableDelimiter":
            style("obs-syntax", from, to);
            return false;
        }
      },
    });

    for (const [at, { depth, text, isFirst }] of items) {
      const line = doc.lineAt(at);
      const attributes = { style: `--depth:${depth}` };
      add("item", Decoration.line({ class: isFirst ? "obs-item obs-item-first" : "obs-item", attributes }), at);
      // Only as much as belongs to the list. Code in an item can start further in.
      const space = isFirst ? 0 : Math.min(text, /^[ \t]*/.exec(line.text)![0].length);
      if (space && !isOpen(at, at + space - 1)) replace(at, at + space);
    }
  }
  return Decoration.set(decorations, true);
}

const inlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildPreview(view.state, view.visibleRanges);
    }
    update({ view, state, startState, docChanged, selectionSet, viewportChanged, transactions }: ViewUpdate) {
      const isParsed = syntaxTree(startState) !== syntaxTree(state);
      const isReleased = startState.field(selectingWithMouse) && !state.field(selectingWithMouse);
      const isMoved = selectionSet && !state.field(selectingWithMouse);
      if (docChanged || isMoved || isReleased || isParsed || viewportChanged || transactions.some((tr) => tr.reconfigured)) {
        this.decorations = buildPreview(state, view.visibleRanges);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
);

/** Opens a link of the text with the modifier key, as a click alone puts the cursor there. */
const followLinks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 || !(isMac ? e.metaKey : e.ctrlKey)) return false;
    const href = (e.target as Element).closest<HTMLElement>("[data-href]")?.dataset.href;
    if (!href) return false;
    const host = document.createElement("div");
    host.innerHTML = renderSafeMarkdown(`[link](<${href}>)`, { resolveUrl: view.state.facet(resolveUrlFacet) });
    const link = host.querySelector("a");
    if (link) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.click();
    }
    return true;
  },
});

/** Turns an editor for Markdown source into one that looks like the finished document. */
export function livePreview(theme: "light" | "dark", resolveUrl?: (href: string) => string | null): Extension {
  return [language, previewContext(theme, resolveUrl), blockPreview, inlinePreview, followLinks];
}
