import { StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { quoteAt, quoteFinder, quoteOf, type AnnotationThread, type PresenceActor } from "@atelier/shared";
import { ArticleText, labelAt, type Passage } from "./articleText.js";
import { overviewOf } from "./blockPreview.js";
import { layOutNotes, markWords, type Box, type MarkedWords, type NotesLayout } from "./notes.js";

export interface EditorNotes {
  annotations: AnnotationThread[];
  /** The comment that is open, or that the pointer is on. */
  activeIds: Array<string | null | undefined>;
  /** Everybody who is here, for the colours of their comments. */
  presence: PresenceActor[];
  /** The others who are in this document. */
  others: PresenceActor[];
}

interface Notes extends EditorNotes {
  /** Where each comment is. They are looked for once, and then go along with every change. */
  comments: ReadonlyMap<string, Passage>;
  /** The line each person is on. */
  people: ReadonlyMap<string, number>;
}

export const setNotes = StateEffect.define<EditorNotes>();
const findAgain = StateEffect.define<null>();

function findComments(doc: Text, annotations: AnnotationThread[], known: ReadonlyMap<string, Passage>): Map<string, Passage> {
  const places = new Map<string, Passage>();
  let find: ReturnType<typeof quoteFinder> | undefined;
  for (const { id, status, anchor } of annotations) {
    if (status !== "open") continue;
    const before = known.get(id);
    if (before && (before.to > before.from || !anchor.quote)) places.set(id, before);
    else if (anchor.quote) {
      const found = (find ??= quoteFinder(doc.toString()))(quoteOf(anchor));
      if (found) places.set(id, { from: found.from, to: found.to });
    } else if (anchor.line && anchor.line <= doc.lines) {
      const { from } = doc.line(anchor.line);
      places.set(id, { from, to: from });
    }
  }
  return places;
}

const moveAlong = (changes: ChangeDesc, places: ReadonlyMap<string, Passage>) =>
  new Map(
    [...places].map(([id, { from, to }]) => {
      const start = changes.mapPos(from, 1);
      return [id, { from: start, to: Math.max(start, changes.mapPos(to, -1)) }];
    })
  );

const NOTHING: Notes = {
  annotations: [],
  activeIds: [],
  presence: [],
  others: [],
  comments: new Map(),
  people: new Map(),
};

const notesField = StateField.define<Notes>({
  create: () => NOTHING,
  update(notes, tr) {
    let next = notes;
    const { doc } = tr.state;
    if (tr.docChanged) {
      const people = new Map([...notes.people].map(([id, at]) => [id, tr.changes.mapPos(at)]));
      next = { ...notes, comments: moveAlong(tr.changes, notes.comments), people };
    }
    for (const effect of tr.effects) {
      if (effect.is(setNotes)) {
        const { annotations, others } = effect.value;
        const people = new Map(
          others.flatMap(({ actorId, activeLine }) =>
            activeLine && activeLine <= doc.lines ? [[actorId, doc.line(activeLine).from] as const] : []
          )
        );
        const isSame = annotations === next.annotations;
        next = { ...effect.value, people, comments: isSame ? next.comments : findComments(doc, annotations, next.comments) };
      } else if (effect.is(findAgain)) {
        next = { ...next, comments: findComments(doc, next.annotations, next.comments) };
      }
    }
    return next;
  },
});

/** Where a comment is, if it is one of those that are shown. */
export const placeOfComment = (state: EditorState, id: string): Passage | undefined => state.field(notesField).comments.get(id);

const FIND_AGAIN_MS = 600;

/** Words that were cut may have been put in again elsewhere. */
const findMovedWords = ViewPlugin.define((view) => {
  let timer = 0;
  const isAnyMissing = () => {
    const { annotations, comments } = view.state.field(notesField);
    return annotations.some(({ id, status, anchor }) => {
      const place = comments.get(id);
      return status === "open" && anchor.quote && (!place || place.from === place.to);
    });
  };
  return {
    update({ docChanged }: ViewUpdate) {
      if (!docChanged || !isAnyMissing()) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => view.dispatch({ effects: findAgain.of(null) }), FIND_AGAIN_MS);
    },
    destroy: () => clearTimeout(timer),
  };
});

const textOfWidgets = new WeakMap<Element, ArticleText>();

/** Where a passage is on the page, as far as it is drawn. */
function drawnAt(view: EditorView, { from, to }: Passage): { box: Box; range?: Range } | null {
  const { doc } = view.state;
  const { viewport } = view;
  if (from > viewport.to || to < viewport.from) return null;
  const block = overviewOf(view.state).blocks.find((it) => it.type !== "code" && it.from <= from && it.to >= to);
  const { node, offset } = view.domAtPos(block ? block.from : Math.max(from, viewport.from));
  const widget = block && node.childNodes[offset];
  if (widget instanceof Element && widget.matches(".obs-block")) {
    if (!textOfWidgets.has(widget)) textOfWidgets.set(widget, new ArticleText(widget));
    const text = textOfWidgets.get(widget)!;
    const source = doc.sliceString(block!.from, block!.to);
    const place = text.find(quoteAt(source, from - block!.from, to - block!.from));
    return place ? { box: text.boxOf(place), range: text.rangeOf(place) } : { box: widget.getBoundingClientRect() };
  }
  const line = view.coordsAtPos(from, 1);
  const range = document.createRange();
  const end = view.domAtPos(Math.min(to, viewport.to));
  range.setStart(node, offset);
  range.setEnd(end.node, end.offset);
  return line && { box: { top: line.top, height: line.bottom - line.top }, range };
}

/** Marks what comments are about, and tells where the notes next to it have to be. */
export function editorNotes(onLayout: (layout: NotesLayout) => void): Extension {
  const read = (view: EditorView): { layout: NotesLayout; words: MarkedWords[] } => {
    const { annotations, activeIds, others, presence, comments, people } = view.state.field(notesField);
    const { scrollDOM: scroller, viewport } = view;
    const { left, top } = scroller.getBoundingClientRect();
    const drawn = annotations.flatMap((annotation) => {
      const place = comments.get(annotation.id);
      const at = place && drawnAt(view, place);
      return at ? [{ annotation, ...at, isActive: activeIds.includes(annotation.id) }] : [];
    });
    const present = others.flatMap((actor) => {
      const at = people.get(actor.actorId);
      if (at === undefined || at < viewport.from || at > viewport.to) return [];
      const { top, height } = view.lineBlockAt(at);
      return [{ actor, box: { top: view.documentTop + top, height } }];
    });
    const frame = { left, top: top - scroller.scrollTop, width: scroller.clientWidth };
    return {
      layout: layOutNotes(view.contentDOM, frame, drawn, present, presence),
      words: drawn.flatMap(({ range, ...it }) => (range && !range.collapsed ? [{ ...it, range }] : [])),
    };
  };
  const follow = ViewPlugin.define((view) => {
    const measure = () =>
      view.requestMeasure({
        key: notesField,
        read,
        write({ layout, words }) {
          markWords(words, view.state.field(notesField).presence);
          onLayout(layout);
        },
      });
    measure();
    return {
      update(update: ViewUpdate) {
        const isChanged = update.startState.field(notesField) !== update.state.field(notesField);
        // What was drawn anew has to be marked again.
        if (isChanged || update.docChanged || update.selectionSet || update.geometryChanged || update.viewportChanged) measure();
      },
      destroy: () => markWords([]),
    };
  });
  return [notesField, findMovedWords, follow];
}

const LINE_MARKS = /^[\s>]*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?)?/i;

/** What somebody clicked on: a line without the marks at its start, the row of a table, or a part of a diagram. */
export function passageAt(view: EditorView, target: Element, coords: { x: number; y: number }): Passage | null {
  const { doc } = view.state;
  const widget = target.closest(".obs-block");
  const start = widget && view.posAtDOM(widget);
  const block = overviewOf(view.state).blocks.find((it) => it.from === start);
  let line = doc.lineAt(view.posAtCoords(coords, false));
  if (block?.type === "table") {
    const row = [...widget!.querySelectorAll("tr")].findIndex((it) => it.contains(target));
    line = doc.line(block.startLine + (row > 0 ? row + 1 : 0));
  } else if (block) {
    const from = block.from + doc.sliceString(block.from, block.to).indexOf(block.content);
    const label = labelAt(target, widget!);
    const part = label && quoteFinder(block.content)({ quote: label });
    return part && part.isSame ? { from: from + part.from, to: from + part.to } : { from, to: from + block.content.length };
  }
  const from = line.from + line.text.match(LINE_MARKS)![0].length;
  return line.text.trim() ? { from, to: line.to } : null;
}
