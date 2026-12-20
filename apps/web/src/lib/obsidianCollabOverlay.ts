import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { AnnotationThread, PresenceActor } from "@atelier/shared";
import { colorForAuthor, shortActorLabel } from "./actor.js";

function safeHexColor(color: string | undefined, fallback = "#2563EB"): string {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
}

export interface CollabOverlayInput {
  annotations: AnnotationThread[];
  pinNumbers: Map<string, number>;
  activeAnnotationId: string | null;
  remotePresence: PresenceActor[];
  activeFile: string;
}

export const setCollabOverlayEffect = StateEffect.define<CollabOverlayInput>();

class CommentEndPillWidget extends WidgetType {
  constructor(
    private readonly annId: string,
    private readonly pinNum: number,
    private readonly authorShort: string,
    private readonly authorFull: string,
    private readonly color: string,
    private readonly active: boolean,
    private readonly replyCount: number,
    private readonly bodyPreview: string
  ) {
    super();
  }

  eq(other: CommentEndPillWidget): boolean {
    return (
      this.annId === other.annId &&
      this.pinNum === other.pinNum &&
      this.authorShort === other.authorShort &&
      this.color === other.color &&
      this.active === other.active &&
      this.replyCount === other.replyCount
    );
  }

  toDOM(): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `obs-ann-pill${this.active ? " is-active" : ""}`;
    btn.dataset.atelierPin = "1";
    btn.dataset.annId = this.annId;
    btn.style.setProperty("--pin-color", this.color);
    btn.title = `${this.authorFull}: ${this.bodyPreview}`;

    const dot = document.createElement("span");
    dot.className = "obs-ann-pill-dot";
    dot.textContent = String(this.pinNum);

    const who = document.createElement("span");
    who.className = "obs-ann-pill-who";
    who.textContent =
      this.replyCount > 0 ? `${this.authorShort} +${this.replyCount}` : this.authorShort;

    btn.append(dot, who);
    return btn;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class PresenceEndPillWidget extends WidgetType {
  constructor(
    private readonly actorId: string,
    private readonly label: string,
    private readonly color: string,
    private readonly statusText: string,
    private readonly isAgent: boolean
  ) {
    super();
  }

  eq(other: PresenceEndPillWidget): boolean {
    return (
      this.actorId === other.actorId &&
      this.label === other.label &&
      this.color === other.color &&
      this.statusText === other.statusText
    );
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = `obs-presence-pill${this.isAgent ? " is-agent" : ""}`;
    span.style.setProperty("--actor-color", this.color);
    span.title = `${this.label}${this.statusText ? ` — ${this.statusText}` : ""}`;

    const dot = document.createElement("span");
    dot.className = "obs-presence-dot";

    const txt = document.createElement("span");
    txt.textContent = shortActorLabel(this.label);

    span.append(dot, txt);
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Pure builder for non-overlapping comment highlights + author pills + remote presence tags.
 * Guarantees strict CodeMirror 6 RangeSetBuilder ordering by (from, startSide, to).
 */
export function buildCollabOverlayDecorations(
  state: EditorState,
  input: CollabOverlayInput
): DecorationSet {
  const doc = state.doc;
  if (doc.length === 0) return Decoration.none;

  const docText = doc.toString();
  const docLower = docText.toLowerCase();
  const items: Array<{ from: number; to: number; deco: Decoration }> = [];

  // 1. Open annotations -> soft translucent quote highlight + non-blocking end-of-line author pill
  let fallbackNum = 1;
  for (const ann of input.annotations) {
    if (ann.status !== "open") continue;
    const pinNum = input.pinNumbers.get(ann.id) ?? fallbackNum++;
    const color = safeHexColor(
      colorForAuthor(ann.authorLabel, ann.authorType, input.remotePresence)
    );
    const active = ann.id === input.activeAnnotationId;

    let matchFrom = -1;
    let matchTo = -1;
    let pillLineNum = -1;

    if (ann.anchor.quote && ann.anchor.quote.trim().length >= 3) {
      const cleanQuote = ann.anchor.quote.trim();
      const needleFull = cleanQuote.slice(0, 90).toLowerCase();
      let idx = docLower.indexOf(needleFull);
      if (idx === -1 && cleanQuote.length > 24) {
        idx = docLower.indexOf(cleanQuote.slice(0, 28).toLowerCase());
      }
      if (idx !== -1) {
        const line = doc.lineAt(idx);
        matchFrom = idx;
        // Clamp inline mark to the matched line so it never crosses block/table widget boundaries
        matchTo = Math.min(idx + Math.min(cleanQuote.length, 90), line.to);
        pillLineNum = line.number;
      }
    }

    if (pillLineNum === -1 && ann.anchor.line && ann.anchor.line >= 1 && ann.anchor.line <= doc.lines) {
      pillLineNum = ann.anchor.line;
    }

    if (pillLineNum === -1) continue;

    const line = doc.line(pillLineNum);
    if (matchFrom >= 0 && matchTo > matchFrom) {
      items.push({
        from: matchFrom,
        to: matchTo,
        deco: Decoration.mark({
          class: active ? "obs-ann-mark is-active" : "obs-ann-mark",
          attributes: {
            "data-ann-id": ann.id,
            style: `--pin-color: ${color};`,
          },
        }),
      });
    }

    items.push({
      from: line.to,
      to: line.to,
      deco: Decoration.widget({
        side: 1,
        widget: new CommentEndPillWidget(
          ann.id,
          pinNum,
          shortActorLabel(ann.authorLabel),
          ann.authorLabel,
          color,
          active,
          ann.replies.length,
          ann.body.slice(0, 120)
        ),
      }),
    });
  }

  // 2. Remote collaborators (humans + agents) -> colored left accent + live end-of-line presence pill
  const lineHasActorAccent = new Set<number>();
  for (const actor of input.remotePresence) {
    if (!actor.activeLine || actor.activeLine < 1 || actor.activeLine > doc.lines) continue;
    if (actor.activeFile && actor.activeFile !== input.activeFile) continue;

    const line = doc.line(actor.activeLine);
    const actorColor = safeHexColor(actor.color, actor.actorType === "agent" ? "#16A34A" : "#2563EB");
    if (!lineHasActorAccent.has(line.number)) {
      lineHasActorAccent.add(line.number);
      items.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({
          class: "obs-presence-line",
          attributes: {
            style: `--actor-color: ${actorColor};`,
          },
        }),
      });
    }

    items.push({
      from: line.to,
      to: line.to,
      deco: Decoration.widget({
        side: 2,
        widget: new PresenceEndPillWidget(
          actor.actorId,
          actor.label,
          actorColor,
          actor.status ?? "",
          actor.actorType === "agent"
        ),
      }),
    });
  }

  if (items.length === 0) return Decoration.none;

  items.sort(
    (a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide || a.to - b.to
  );

  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(item.from, item.to, item.deco);
  }
  return builder.finish();
}

const EMPTY_INPUT: CollabOverlayInput = {
  annotations: [],
  pinNumbers: new Map(),
  activeAnnotationId: null,
  remotePresence: [],
  activeFile: "",
};

interface CollabOverlayState {
  input: CollabOverlayInput;
  decorations: DecorationSet;
}

const collabOverlayField = StateField.define<CollabOverlayState>({
  create(state) {
    return {
      input: EMPTY_INPUT,
      decorations: buildCollabOverlayDecorations(state, EMPTY_INPUT),
    };
  },
  update(val, tr) {
    let nextInput = val.input;
    let changed = tr.docChanged;
    for (const ef of tr.effects) {
      if (ef.is(setCollabOverlayEffect)) {
        nextInput = ef.value;
        changed = true;
      }
    }
    if (!changed) return val;
    return {
      input: nextInput,
      decorations: buildCollabOverlayDecorations(tr.state, nextInput),
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

export function obsidianCollabOverlayExtension(): Extension {
  return collabOverlayField;
}
