import type { AnnotationThread, PresenceActor } from "@atelier/shared";
import { AGENT_COLOR, COLLAB_PALETTE, colorForAuthor } from "./actor.js";

/** A comment or a person, next to the line of text where it belongs. */
export interface Note {
  id: string;
  /** The middle of that line. */
  y: number;
  color: string;
  annotation?: AnnotationThread;
  actor?: PresenceActor;
}

export interface NotesLayout {
  /** Where the text begins and ends, and how much space there is after it. */
  left: number;
  right: number;
  room: number;
  notes: Note[];
  /** Next to the blocks where somebody is. */
  bars: Array<{ id: string; color: string; top: number; height: number }>;
}

export type Box = Pick<DOMRect, "top" | "height">;

const NOTE_HEIGHT = 20;
const LINE_HEIGHT = 28;

/** Puts notes next to where they belong, and those that belong to the same line one below the other. */
export function layOutNotes(
  article: HTMLElement,
  frame: { left: number; top: number; width: number },
  comments: Array<{ annotation: AnnotationThread; box: Box }>,
  people: Array<{ actor: PresenceActor; box: Box }>,
  presence?: PresenceActor[]
): NotesLayout {
  const box = article.getBoundingClientRect();
  const { paddingLeft, paddingRight } = getComputedStyle(article);
  const right = box.right - parseFloat(paddingRight) - frame.left;
  const middleOf = ({ top, height }: Box) => top + Math.min(height, LINE_HEIGHT) / 2 - frame.top;

  const notes: Note[] = [
    ...comments.map(({ annotation, box }) => ({
      id: annotation.id,
      y: middleOf(box),
      color: colorOfComment(annotation, presence),
      annotation,
    })),
    ...people.map(({ actor, box }) => ({ id: actor.actorId, y: middleOf(box), color: colorOf(actor), actor })),
  ].sort((a, b) => a.y - b.y);
  notes.forEach((note, i) => {
    if (i > 0) note.y = Math.max(note.y, notes[i - 1]!.y + NOTE_HEIGHT);
  });
  return {
    left: box.left + parseFloat(paddingLeft) - frame.left,
    right,
    room: frame.width - right,
    notes,
    bars: people.map(({ actor, box }) => ({ id: actor.actorId, color: colorOf(actor), top: box.top - frame.top, height: box.height })),
  };
}

const colorOf = ({ color, actorType }: PresenceActor): string =>
  /^#[0-9a-f]{6}$/i.test(color) ? color : actorType === "agent" ? AGENT_COLOR : COLLAB_PALETTE[0];

const colorOfComment = ({ authorLabel, authorType }: AnnotationThread, presence?: PresenceActor[]): string =>
  colorForAuthor(authorLabel, authorType, presence);

const COLORS: readonly string[] = [...COLLAB_PALETTE, AGENT_COLOR];

/** The browser draws these over the words that comments are about, so nothing in the text changes for them. */
export function markStyles(theme: "light" | "dark"): string {
  const [usual, active] = theme === "dark" ? [38, 70] : [16, 36];
  const rules = COLORS.map((color, i) => {
    const mark = (strength: number) => `background-color: color-mix(in srgb, ${color} ${strength}%, transparent)`;
    return `::highlight(comment-${i}) { ${mark(usual)} } ::highlight(comment-active-${i}) { ${mark(active)} }`;
  });
  return `@media screen { ${rules.join(" ")} }`;
}

export interface MarkedWords {
  annotation: AnnotationThread;
  range: Range;
  isActive: boolean;
}

/** Marks the words that comments are about, in place of those that were marked before. */
export function markWords(words: MarkedWords[], presence?: PresenceActor[]): void {
  if (!CSS.highlights) return;
  const marks = new Map<string, Highlight>();
  for (const { annotation, range, isActive } of words) {
    const color = Math.max(0, COLORS.indexOf(colorOfComment(annotation, presence)));
    const name = `comment-${isActive ? "active-" : ""}${color}`;
    marks.set(name, (marks.get(name) ?? new Highlight()).add(range));
  }
  for (const name of [...CSS.highlights.keys()]) if (name.startsWith("comment-") && !marks.has(name)) CSS.highlights.delete(name);
  for (const [name, highlight] of marks) CSS.highlights.set(name, highlight);
}
