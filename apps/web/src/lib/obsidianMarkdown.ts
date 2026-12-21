import {
  Facet,
  RangeSetBuilder,
  StateField,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import katex from "katex";
import DOMPurify from "dompurify";
import { renderSafeMarkdown } from "./markdown.js";

export const obsidianThemeFacet = Facet.define<"light" | "dark", "light" | "dark">({
  combine: (vals) => vals[vals.length - 1] ?? "light",
});

function selectionTouchesRange(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function selectionTouchesLine(state: EditorState, lineFrom: number, lineTo: number): boolean {
  return selectionTouchesRange(state, lineFrom, lineTo);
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

    // 1. Fenced code block (``` or ```mermaid)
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
          type: lang === "mermaid" ? "mermaid" : "code",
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

    // 2. Display Math block ($$ ... $$)
    if (trimmed === "$$") {
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim() !== "$$") {
        j++;
      }
      if (j < lines.length) {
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
    const singleLineMath = trimmed.match(/^\$\$(.+)\$\$$/);
    if (singleLineMath) {
      blocks.push({
        type: "math",
        from: lineOffsets[i]!,
        to: lineOffsets[i]! + line.length,
        startLine: i + 1,
        endLine: i + 1,
        content: singleLineMath[1]!.trim(),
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

class TableBlockWidget extends WidgetType {
  constructor(
    private readonly markdown: string,
    private readonly pos: number
  ) {
    super();
  }
  eq(other: TableBlockWidget) {
    return this.markdown === other.markdown;
  }
  get estimatedHeight() {
    const rows = Math.max(2, this.markdown.split("\n").length - 1);
    return Math.min(900, Math.max(100, rows * 52 + 48));
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "obs-widget-table-host";

    const scroller = document.createElement("div");
    scroller.className = "obs-widget-table";
    scroller.title = "Swipe horizontally to scroll · Tap to edit Markdown";
    scroller.innerHTML = renderSafeMarkdown(this.markdown);
    wrap.appendChild(scroller);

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
      if (view.state.readOnly) return;
      if (window.getSelection()?.toString().trim()) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: resolveLivePos(view, wrap, this.pos) } });
      view.focus();
    });
    return wrap;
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
    const wrap = document.createElement("div");
    wrap.className = "obs-widget-math";
    wrap.title = "Click to edit math";
    const rendered = katex.renderToString(this.expr, {
      displayMode: true,
      throwOnError: false,
    });
    wrap.innerHTML = DOMPurify.sanitize(rendered, {
      ADD_ATTR: ["aria-hidden", "style"],
    });
    wrap.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: resolveLivePos(view, wrap, this.pos) } });
      view.focus();
    });
    return wrap;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(
    private readonly expr: string,
    private readonly pos: number
  ) {
    super();
  }
  eq(other: InlineMathWidget) {
    return this.expr === other.expr;
  }
  toDOM(view: EditorView) {
    const span = document.createElement("span");
    span.className = "obs-inline-math";
    const rendered = katex.renderToString(this.expr, {
      displayMode: false,
      throwOnError: false,
    });
    span.innerHTML = DOMPurify.sanitize(rendered, {
      ADD_ATTR: ["aria-hidden", "style"],
    });
    span.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: resolveLivePos(view, span, this.pos) } });
      view.focus();
    });
    return span;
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
    const wrap = document.createElement("div");
    wrap.className = "obs-widget-mermaid";
    if (!view.state.readOnly) {
      wrap.style.cursor = "pointer";
      wrap.title = "Click to edit Mermaid source";
    }

    const bar = document.createElement("div");
    bar.className = "obs-widget-bar";
    const lbl = document.createElement("span");
    lbl.textContent = "MERMAID";
    bar.append(lbl);

    const openForEdit = (e: MouseEvent) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({ selection: { anchor: resolveLivePos(view, wrap, this.pos) } });
      view.focus();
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
    wrap.append(bar, canvas);

    const code = this.code;
    const theme = this.theme;
    import("mermaid")
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          theme: theme === "dark" ? "dark" : "neutral",
          securityLevel: "strict",
          htmlLabels: false,
          flowchart: { htmlLabels: false },
        });
        return mermaid.render(`obs-mmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, code);
      })
      .then(({ svg }) => {
        canvas.innerHTML = DOMPurify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ["script", "foreignObject"],
          FORBID_ATTR: ["onload", "onerror", "onclick"],
        });
      })
      .catch(() => {
        const pre = document.createElement("pre");
        pre.textContent = code;
        canvas.replaceChildren(pre);
      });

    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly pos: number
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return this.checked === other.checked && this.pos === other.pos;
  }
  toDOM(view: EditorView) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.className = "obs-checkbox";
    input.addEventListener("click", (e) => {
      if (view.state.readOnly) {
        e.preventDefault();
      }
    });
    input.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const next = this.checked ? "[ ]" : "[x]";
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 3, insert: next },
      });
    });
    return input;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "obs-bullet";
    span.textContent = "•";
    return span;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement("div");
    hr.className = "obs-hr";
    return hr;
  }
}

// -------------------- StateField for Multi-Line Block Widgets --------------------

function buildBlockDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const docText = state.doc.toString();
  const blocks = detectMarkdownBlocks(docText);
  const theme = state.facet(obsidianThemeFacet);

  for (const blk of blocks) {
    if (blk.type === "code") continue; // Styled line-by-line in ViewPlugin so code stays editable smoothly
    const active = !state.readOnly && selectionTouchesRange(state, blk.from, blk.to);
    if (active) continue;

    if (blk.type === "table") {
      builder.add(
        blk.from,
        blk.to,
        Decoration.replace({
          widget: new TableBlockWidget(blk.content, blk.from),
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

const blockLivePreviewField = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockDecorations(state);
  },
  update(deco, tr) {
    if (tr.docChanged || tr.selection || tr.reconfigured) {
      return buildBlockDecorations(tr.state);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// -------------------- ViewPlugin for Line & Inline Live Preview --------------------

export function buildInlineDecorationsForState(
  state: EditorState,
  visibleRanges: ReadonlyArray<{ from: number; to: number }>
): DecorationSet {
  const docText = state.doc.toString();
  const blocks = detectMarkdownBlocks(docText);

  // Build quick lookup of lines inside fenced code blocks or replaced blocks
  const codeLines = new Set<number>();
  const codeFenceEdgeLines = new Set<number>();
  const replacedLines = new Set<number>();

  for (const b of blocks) {
    if (b.type === "code") {
      codeFenceEdgeLines.add(b.startLine);
      codeFenceEdgeLines.add(b.endLine);
      for (let ln = b.startLine; ln <= b.endLine; ln++) codeLines.add(ln);
    } else if (state.readOnly || !selectionTouchesRange(state, b.from, b.to)) {
      for (let ln = b.startLine; ln <= b.endLine; ln++) replacedLines.add(ln);
    }
  }

  const items: Array<{ from: number; to: number; deco: Decoration }> = [];
  const seenLines = new Set<number>();

  for (const { from: visFrom, to: visTo } of visibleRanges) {
    let pos = visFrom;
    while (pos <= visTo) {
      const line = state.doc.lineAt(pos);
      const ln = line.number;
      pos = line.to + 1;

      if (seenLines.has(ln) || replacedLines.has(ln)) continue;
      seenLines.add(ln);

      const text = line.text;
      const lineActive = !state.readOnly && selectionTouchesLine(state, line.from, line.to);

      // Fenced code blocks styling
      if (codeLines.has(ln)) {
        items.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({
            class: codeFenceEdgeLines.has(ln) ? "obs-code-fence" : "obs-code-line",
          }),
        });
        continue;
      }

      // Horizontal rule (--- / ***)
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(text) && !lineActive) {
        items.push({
          from: line.from,
          to: line.to,
          deco: Decoration.replace({ widget: new HrWidget() }),
        });
        continue;
      }

      // Headings (# .. ######)
      const hMatch = text.match(/^(#{1,6})(\s+)/);
      if (hMatch) {
        const level = hMatch[1]!.length;
        items.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: `obs-h${Math.min(level, 4)}` }),
        });
        if (!lineActive) {
          items.push({
            from: line.from,
            to: line.from + hMatch[0].length,
            deco: Decoration.replace({}),
          });
        } else {
          items.push({
            from: line.from,
            to: line.from + hMatch[1]!.length,
            deco: Decoration.mark({ class: "obs-syntax" }),
          });
        }
      }

      // Blockquote (> )
      const qMatch = text.match(/^(\s*>\s?)/);
      if (qMatch) {
        items.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: "obs-quote" }),
        });
        if (!lineActive) {
          items.push({
            from: line.from,
            to: line.from + qMatch[1]!.length,
            deco: Decoration.replace({}),
          });
        }
      }

      // Task checkbox (- [ ] / - [x])
      const taskMatch = text.match(/^(\s*[-*+]\s+)(\[[ xX]\])(\s+)/);
      if (taskMatch) {
        const boxStart = line.from + taskMatch[1]!.length;
        const checked = taskMatch[2]!.toLowerCase() === "[x]";
        if (!lineActive) {
          items.push({
            from: line.from + (text.match(/^\s*/)?.[0].length ?? 0),
            to: boxStart + 3,
            deco: Decoration.replace({ widget: new CheckboxWidget(checked, boxStart) }),
          });
          if (checked) {
            items.push({
              from: boxStart + 3,
              to: line.to,
              deco: Decoration.mark({ class: "obs-task-done" }),
            });
          }
        }
      } else {
        // Regular unordered bullet (- item / * item)
        const bulletMatch = text.match(/^(\s*)([-*+])(\s+)/);
        if (bulletMatch && !lineActive) {
          const markerFrom = line.from + bulletMatch[1]!.length;
          items.push({
            from: markerFrom,
            to: markerFrom + 1,
            deco: Decoration.replace({ widget: new BulletWidget() }),
          });
        }
      }

      // Inline spans (shield inline code first so `**not bold**` stays literal)
      const occupied: Array<[number, number]> = [];
      const overlaps = (a: number, b: number) => occupied.some(([x, y]) => a < y && b > x);

      // Inline code (`code`)
      for (const m of text.matchAll(/`([^`\n]+)`/g)) {
        const s = line.from + (m.index ?? 0);
        const e = s + m[0].length;
        occupied.push([s, e]);
        const active = !state.readOnly && selectionTouchesRange(state, s, e);
        items.push({ from: s + 1, to: e - 1, deco: Decoration.mark({ class: "obs-inline-code" }) });
        if (!active) {
          items.push({ from: s, to: s + 1, deco: Decoration.replace({}) });
          items.push({ from: e - 1, to: e, deco: Decoration.replace({}) });
        } else {
          items.push({ from: s, to: s + 1, deco: Decoration.mark({ class: "obs-syntax" }) });
          items.push({ from: e - 1, to: e, deco: Decoration.mark({ class: "obs-syntax" }) });
        }
      }

      // Inline KaTeX math ($expr$) — currency-safe
      for (const m of text.matchAll(/(?<![\\$\d])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g)) {
        const expr = m[1]!;
        if (/^\d[\d,.\s]*(?:and|to|or|-)?\s*$/i.test(expr)) continue;
        const s = line.from + (m.index ?? 0);
        const e = s + m[0].length;
        if (overlaps(s, e)) continue;
        occupied.push([s, e]);
        const active = !state.readOnly && selectionTouchesRange(state, s, e);
        if (!active) {
          items.push({
            from: s,
            to: e,
            deco: Decoration.replace({ widget: new InlineMathWidget(expr, s) }),
          });
        }
      }

      // Links ([label](url))
      for (const m of text.matchAll(/\[([^\]\n]+)\]\(([^)\n]+)\)/g)) {
        const s = line.from + (m.index ?? 0);
        const e = s + m[0].length;
        if (overlaps(s, e)) continue;
        occupied.push([s, e]);
        const labelLen = m[1]!.length;
        const active = !state.readOnly && selectionTouchesRange(state, s, e);
        items.push({
          from: s + 1,
          to: s + 1 + labelLen,
          deco: Decoration.mark({ class: "obs-link" }),
        });
        if (!active) {
          items.push({ from: s, to: s + 1, deco: Decoration.replace({}) });
          items.push({ from: s + 1 + labelLen, to: e, deco: Decoration.replace({}) });
        }
      }

      // Bold (**text**)
      for (const m of text.matchAll(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g)) {
        const s = line.from + (m.index ?? 0);
        const e = s + m[0].length;
        if (overlaps(s, e)) continue;
        occupied.push([s, e]);
        const active = !state.readOnly && selectionTouchesRange(state, s, e);
        items.push({ from: s + 2, to: e - 2, deco: Decoration.mark({ class: "obs-bold" }) });
        if (!active) {
          items.push({ from: s, to: s + 2, deco: Decoration.replace({}) });
          items.push({ from: e - 2, to: e, deco: Decoration.replace({}) });
        } else {
          items.push({ from: s, to: s + 2, deco: Decoration.mark({ class: "obs-syntax" }) });
          items.push({ from: e - 2, to: e, deco: Decoration.mark({ class: "obs-syntax" }) });
        }
      }

      // Strikethrough (~~text~~)
      for (const m of text.matchAll(/~~(?!\s)([^~\n]+?)(?<!\s)~~/g)) {
        const s = line.from + (m.index ?? 0);
        const e = s + m[0].length;
        if (overlaps(s, e)) continue;
        occupied.push([s, e]);
        const active = !state.readOnly && selectionTouchesRange(state, s, e);
        items.push({ from: s + 2, to: e - 2, deco: Decoration.mark({ class: "obs-strike" }) });
        if (!active) {
          items.push({ from: s, to: s + 2, deco: Decoration.replace({}) });
          items.push({ from: e - 2, to: e, deco: Decoration.replace({}) });
        } else {
          items.push({ from: s, to: s + 2, deco: Decoration.mark({ class: "obs-syntax" }) });
          items.push({ from: e - 2, to: e, deco: Decoration.mark({ class: "obs-syntax" }) });
        }
      }

      // Italic (*text*) — CommonMark-safe so `2 * 3 * 4` stays literal
      for (const m of text.matchAll(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g)) {
        const s = line.from + (m.index ?? 0);
        const e = s + m[0].length;
        if (overlaps(s, e)) continue;
        occupied.push([s, e]);
        const active = !state.readOnly && selectionTouchesRange(state, s, e);
        items.push({ from: s + 1, to: e - 1, deco: Decoration.mark({ class: "obs-italic" }) });
        if (!active) {
          items.push({ from: s, to: s + 1, deco: Decoration.replace({}) });
          items.push({ from: e - 1, to: e, deco: Decoration.replace({}) });
        } else {
          items.push({ from: s, to: s + 1, deco: Decoration.mark({ class: "obs-syntax" }) });
          items.push({ from: e - 1, to: e, deco: Decoration.mark({ class: "obs-syntax" }) });
        }
      }
    }
  }

  // RangeSetBuilder requires sorted ranges by (from, startSide, to)
  items.sort(
    (a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide || a.to - b.to
  );
  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(item.from, item.to, item.deco);
  }
  return builder.finish();
}

const inlineLivePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildInlineDecorationsForState(view.state, view.visibleRanges);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.transactions.some((t) => t.reconfigured)
      ) {
        this.decorations = buildInlineDecorationsForState(
          update.view.state,
          update.view.visibleRanges
        );
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

export function obsidianLivePreviewExtension(theme: "light" | "dark"): Extension {
  return [
    obsidianThemeFacet.of(theme),
    blockLivePreviewField,
    inlineLivePreviewPlugin,
  ];
}
