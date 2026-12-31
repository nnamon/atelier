import {
  Facet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import katex from "katex";
import DOMPurify from "dompurify";
import { showMermaid } from "./markdownEnhance.js";
import { isDisplayFormula, propertiesLength, provideKatex, renderSafeMarkdown } from "./markdown.js";

provideKatex(katex);

type UrlResolver = (href: string) => string | null;

const themeFacet = Facet.define<"light" | "dark", "light" | "dark">({ combine: (all) => all[0] ?? "light" });

/** Finds the files that pictures and links name. */
export const resolveUrlFacet = Facet.define<UrlResolver, UrlResolver>({ combine: (all) => all[0] ?? (() => null) });

const setSelecting = StateEffect.define<boolean>();

/** While the mouse button is down nothing opens or closes, or the text would move under the mouse. */
export const selectingWithMouse = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((is, effect) => (effect.is(setSelecting) ? effect.value : is), value),
});

const watchMouse = ViewPlugin.define((view) => {
  const set = (is: boolean) => {
    if (view.state.field(selectingWithMouse) !== is) view.dispatch({ effects: setSelecting.of(is) });
  };
  const onDown = (e: PointerEvent) => {
    if (e.button === 0) set(true);
  };
  const onUp = () => set(false);
  view.contentDOM.addEventListener("pointerdown", onDown, true);
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, onUp);
  return {
    destroy() {
      view.contentDOM.removeEventListener("pointerdown", onDown, true);
      for (const type of ["pointerup", "pointercancel"]) window.removeEventListener(type, onUp);
    },
  };
});

/** A picture has its height only once it has loaded, but the editor measures lines only when something in them changes. */
const watchPictures = ViewPlugin.define(({ contentDOM }) => {
  const onLoad = ({ target }: Event) => target instanceof HTMLImageElement && target.setAttribute("data-loaded", "");
  contentDOM.addEventListener("load", onLoad, true);
  return { destroy: () => contentDOM.removeEventListener("load", onLoad, true) };
});

export function previewContext(theme: "light" | "dark", resolveUrl?: UrlResolver): Extension {
  return [themeFacet.of(theme), resolveUrl ? resolveUrlFacet.of(resolveUrl) : [], selectingWithMouse, watchMouse, watchPictures];
}

/** Whether somebody is changing this part and needs to see its source: the cursor is at it, or all they selected is in it. */
export function isOpenForEditing(state: EditorState, from: number, to: number): boolean {
  if (state.readOnly) return false;
  return state.selection.ranges.some((it) => (it.empty ? it.from <= to && it.to >= from : it.from >= from && it.to <= to));
}

// -------------------- Pure Markdown Block Scanner (also unit-testable) --------------------

export interface DetectedBlock {
  type: "table" | "math" | "mermaid" | "code";
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  content: string;
  lang?: string;
}

export function detectMarkdownBlocks(docText: string): DetectedBlock[] {
  const lines = docText.split("\n");
  const blocks: DetectedBlock[] = [];
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // 1. Fenced code block (```, ```mermaid or ```math)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([a-zA-Z0-9_-]*)/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!.slice(0, 3);
      const lang = (fenceMatch[2] ?? "").toLowerCase();
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim().startsWith(marker)) {
        j++;
      }
      if (j < lines.length) {
        const from = lineOffsets[i]!;
        const to = lineOffsets[j]! + lines[j]!.length;
        const inner = lines.slice(i + 1, j).join("\n");
        blocks.push({
          type: lang === "mermaid" || lang === "math" ? lang : "code",
          from,
          to,
          startLine: i + 1,
          endLine: j + 1,
          content: inner,
          lang,
        });
        i = j + 1;
        continue;
      }
    }

    // 2. Display Math block ($$ ... $$ or \\[ ... \\])
    const mathEnd = trimmed === "$$" ? "$$" : trimmed === "\\[" ? "\\]" : undefined;
    if (mathEnd) {
      let j = i + 1;
      while (lines[j]?.trim() && lines[j]!.trim() !== mathEnd) {
        j++;
      }
      if (lines[j]?.trim()) {
        const from = lineOffsets[i]!;
        const to = lineOffsets[j]! + lines[j]!.length;
        blocks.push({
          type: "math",
          from,
          to,
          startLine: i + 1,
          endLine: j + 1,
          content: lines.slice(i + 1, j).join("\n").trim(),
        });
        i = j + 1;
        continue;
      }
    }
    const singleLineMath = trimmed.match(/^\$\$(.+)\$\$$|^\\\[(.+)\\\]$/);
    const formula = singleLineMath?.[1] ?? singleLineMath?.[2];
    if (formula && (singleLineMath![1] || isDisplayFormula(formula))) {
      blocks.push({
        type: "math",
        from: lineOffsets[i]!,
        to: lineOffsets[i]! + line.length,
        startLine: i + 1,
        endLine: i + 1,
        content: formula.trim(),
      });
      i++;
      continue;
    }

    // 3. GFM Pipe Table (header row + separator row like | :--- | --- |)
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\|?[\s:]*-{3,}[\s:]*(\|[\s:]*-{3,}[\s:]*)+\|?$/.test(lines[i + 1]!.trim())
    ) {
      let j = i + 2;
      while (j < lines.length && lines[j]!.trim().includes("|") && lines[j]!.trim() !== "") {
        j++;
      }
      const endIdx = j - 1;
      const from = lineOffsets[i]!;
      const to = lineOffsets[endIdx]! + lines[endIdx]!.length;
      blocks.push({
        type: "table",
        from,
        to,
        startLine: i + 1,
        endLine: endIdx + 1,
        content: lines.slice(i, j).join("\n"),
      });
      i = j;
      continue;
    }

    i++;
  }

  return blocks;
}

interface Overview {
  blocks: DetectedBlock[];
  /** Addresses from lines such as `[name]: https://example.com`. */
  references: Map<string, string>;
  /** Where the properties at the start of the document end. */
  propertiesEnd: number;
}
const overviews = new WeakMap<Text, Overview>();

/** What has to be known about the whole document. It is read once per change and not with every move of the cursor. */
export function overviewOf({ doc }: EditorState): Overview {
  let overview = overviews.get(doc);
  if (!overview) {
    const text = doc.toString();
    const references = new Map<string, string>();
    for (const [, name, href] of text.matchAll(/^ {0,3}\[(?!\^)([^\]\n]+)\]:[ \t]*<?([^\s>]+)/gm)) references.set(name!.toLowerCase(), href!);
    overview = { blocks: detectMarkdownBlocks(text), references, propertiesEnd: propertiesLength(text) };
    overviews.set(doc, overview);
  }
  return overview;
}

// -------------------- CodeMirror Widgets --------------------

function resolveLivePos(view: EditorView, dom: HTMLElement, fallback: number): number {
  try {
    const pos = view.posAtDOM(dom);
    if (typeof pos === "number" && pos >= 0 && pos <= view.state.doc.length) {
      return pos;
    }
  } catch {
    // Fall back to captured offset
  }
  return Math.min(fallback, view.state.doc.length);
}

/** Puts the cursor into what a widget stands for, which shows its source. */
export function editAt(view: EditorView, dom: HTMLElement, pos: number, e: Event): void {
  if (view.state.readOnly) return;
  e.preventDefault();
  view.dispatch({ selection: { anchor: resolveLivePos(view, dom, pos) } });
  view.focus();
}

/** Stands in for whole lines. The editor can't see margins, and with them a click further down would land on another line. */
function blockOf(...content: HTMLElement[]): HTMLElement {
  const block = document.createElement("div");
  block.className = "obs-block";
  block.append(...content);
  return block;
}

class TableBlockWidget extends WidgetType {
  constructor(
    private readonly markdown: string,
    private readonly pos: number,
    private readonly resolveUrl: UrlResolver
  ) {
    super();
  }
  eq(other: TableBlockWidget) {
    const hasFiles = /\]\((?!https?:|#)/.test(this.markdown);
    return this.markdown === other.markdown && (!hasFiles || this.resolveUrl === other.resolveUrl);
  }
  get estimatedHeight() {
    const rows = Math.max(2, this.markdown.split("\n").length - 1);
    return Math.min(900, Math.max(100, rows * 52 + 48));
  }
  toDOM(view: EditorView) {
    const scroller = document.createElement("div");
    scroller.className = "obs-widget-table";
    scroller.title = "Swipe horizontally to scroll · Tap to edit Markdown";
    scroller.innerHTML = renderSafeMarkdown(this.markdown, { resolveUrl: this.resolveUrl });
    const block = blockOf(scroller);

    let startX = 0;
    let startY = 0;
    let dragged = false;

    scroller.addEventListener(
      "pointerdown",
      (e) => {
        startX = e.clientX;
        startY = e.clientY;
        dragged = false;
      },
      { passive: true }
    );
    scroller.addEventListener(
      "pointermove",
      (e) => {
        if (Math.abs(e.clientX - startX) > 6 || Math.abs(e.clientY - startY) > 6) {
          dragged = true;
        }
      },
      { passive: true }
    );

    scroller.addEventListener("click", (e) => {
      if (dragged) return;
      const target = e.target as HTMLElement;
      if (target.closest("a")) {
        if (view.state.readOnly) e.preventDefault();
        return;
      }
      if (window.getSelection()?.toString().trim()) return;
      editAt(view, block, this.pos, e);
    });
    return block;
  }
  /** What is in a table is where its row is. */
  coordsAt(dom: HTMLElement, pos: number) {
    const line = pos < this.markdown.length ? this.markdown.slice(0, pos).split("\n").length - 1 : 0;
    // The line under the header isn't shown.
    const cell = line > 0 && dom.querySelectorAll("tr")[line - 1]?.cells[0];
    if (!cell) return null;
    const words = document.createRange();
    words.selectNodeContents(cell);
    const { left, top, bottom } = words.getClientRects()[0] ?? cell.getBoundingClientRect();
    return { left, right: left, top, bottom };
  }
  ignoreEvent(event: Event) {
    // Let native browser touch/wheel/pointer gestures scroll the table smoothly without CM6 hijacking
    return (
      event.type === "scroll" ||
      event.type === "wheel" ||
      event.type.startsWith("touch") ||
      event.type.startsWith("pointer") ||
      event.type === "mousedown"
    );
  }
}

class MathBlockWidget extends WidgetType {
  constructor(
    private readonly expr: string,
    private readonly pos: number
  ) {
    super();
  }
  eq(other: MathBlockWidget) {
    return this.expr === other.expr;
  }
  toDOM(view: EditorView) {
    const formula = document.createElement("div");
    formula.className = "obs-widget-math";
    formula.title = "Click to edit math";
    const rendered = katex.renderToString(this.expr, {
      displayMode: true,
      throwOnError: false,
    });
    formula.innerHTML = DOMPurify.sanitize(rendered, {
      ADD_ATTR: ["aria-hidden", "style"],
    });
    const block = blockOf(formula);
    formula.addEventListener("mousedown", (e) => editAt(view, block, this.pos, e));
    return block;
  }
}

class MermaidBlockWidget extends WidgetType {
  constructor(
    private readonly code: string,
    private readonly theme: "light" | "dark",
    private readonly pos: number,
    private readonly readOnly: boolean
  ) {
    super();
  }
  eq(other: MermaidBlockWidget) {
    return (
      this.code === other.code &&
      this.theme === other.theme &&
      this.readOnly === other.readOnly
    );
  }
  get estimatedHeight() {
    return 240;
  }
  toDOM(view: EditorView) {
    const diagram = document.createElement("div");
    diagram.className = "obs-widget-mermaid";
    if (!view.state.readOnly) {
      diagram.style.cursor = "pointer";
      diagram.title = "Click to edit Mermaid source";
    }
    const block = blockOf(diagram);

    const bar = document.createElement("div");
    bar.className = "obs-widget-bar";
    const lbl = document.createElement("span");
    lbl.textContent = "MERMAID";
    bar.append(lbl);

    const openForEdit = (e: MouseEvent) => {
      if (!view.state.readOnly) e.stopPropagation();
      editAt(view, block, this.pos, e);
    };

    if (!view.state.readOnly) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("mousedown", openForEdit);
      bar.append(editBtn);
    }

    const canvas = document.createElement("div");
    canvas.className = "obs-mermaid-canvas";
    canvas.textContent = "Rendering diagram…";
    canvas.addEventListener("mousedown", openForEdit);
    diagram.append(bar, canvas);

    canvas.dataset.mermaid = encodeURIComponent(this.code);
    showMermaid(canvas, this.code, this.theme);
    return block;
  }
  ignoreEvent() {
    return false;
  }
}

// -------------------- StateField for Multi-Line Block Widgets --------------------

function buildBlockDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const theme = state.facet(themeFacet);

  for (const blk of overviewOf(state).blocks) {
    // Code is styled line by line, so that it can be edited where it stands.
    if (blk.type === "code" || isOpenForEditing(state, blk.from, blk.to)) continue;

    if (blk.type === "table") {
      builder.add(
        blk.from,
        blk.to,
        Decoration.replace({
          widget: new TableBlockWidget(blk.content, blk.from, state.facet(resolveUrlFacet)),
          block: true,
        })
      );
    } else if (blk.type === "math") {
      builder.add(
        blk.from,
        blk.to,
        Decoration.replace({
          widget: new MathBlockWidget(blk.content, blk.from),
          block: true,
        })
      );
    } else if (blk.type === "mermaid") {
      builder.add(
        blk.from,
        blk.to,
        Decoration.replace({
          widget: new MermaidBlockWidget(blk.content, theme, blk.from, state.readOnly),
          block: true,
        })
      );
    }
  }
  return builder.finish();
}

/** Tables, formulas and diagrams, shown as what they mean unless somebody is editing them. */
export const blockPreview = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockDecorations(state);
  },
  update(deco, tr) {
    const isSelecting = tr.state.field(selectingWithMouse);
    const isReleased = !isSelecting && tr.startState.field(selectingWithMouse, false);
    const isMoved = tr.selection && !isSelecting;
    return tr.docChanged || isMoved || isReleased || tr.reconfigured ? buildBlockDecorations(tr.state) : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});
