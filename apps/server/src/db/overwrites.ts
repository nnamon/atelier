import { textSplices } from "@atelier/shared";

type Files = Record<string, string>;

/** What people did to an artifact between two versions that agents wrote. */
export interface PersonalEdit {
  before: Files;
  after: Files;
}

/** How much text on either side tells where a change was made. */
const CONTEXT = 30;
/** Shorter additions within a line are easily dropped on purpose when a sentence is put in other words. */
const MIN_PASSAGE = 15;
/** Each change is searched for in the whole text. */
const MAX_CHANGES = 300;
const MAX_QUOTE = 120;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const allText = (files: Files) => flat(Object.values(files).join("\n"));
const isPassage = (text: string) => text.trim().length >= MIN_PASSAGE || /^\n|\n$/.test(text);

const quote = (text: string) => `"${text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE).trimEnd()}…` : text}"`;

/** The line around a change, or as much of that as fits. */
function excerpt(text: string, at: number, length: number): string {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = text.indexOf("\n", at + length);
  return flat(text.slice(Math.max(lineStart, at - 2 * CONTEXT), Math.min(lineEnd < 0 ? Infinity : lineEnd, at + length + CONTEXT)));
}

/**
 * What people changed and `next` would undo. That happens when an agent writes a whole file from a copy that is older than
 * the change. Such a copy still has the place as it was, or nothing at all of a passage that somebody added.
 */
export function undoneBy(next: Files, current: Files, edits: Iterable<PersonalEdit>): string[] {
  const now = allText(current);
  const then = allText(next);
  const undone = new Set<string>();
  let changes = 0;

  /** Whether none of the words that came with a passage are left. Then it wasn't put in other ones either. */
  const isGone = (passage: string, before: Files) => {
    if (!now.includes(passage) || then.includes(passage)) return false;
    const [old, left] = [allText(before).toLowerCase(), then.toLowerCase()];
    const words = passage.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
    const ownWords = words.filter((word) => !old.includes(word)).slice(0, 50);
    return ownWords.length > 0 && !ownWords.some((word) => left.includes(word));
  };

  for (const { before, after } of edits) {
    for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const [from, to] = [before[path] ?? "", after[path] ?? ""];
      let shift = 0;
      for (const { at, remove, insert } of textSplices(from, to)) {
        if (++changes > MAX_CHANGES) return [...undone];
        const place = flat(from.slice(Math.max(0, at - CONTEXT), at + remove + CONTEXT));
        const isAsBefore = then.includes(place) && !now.includes(place);
        if (isAsBefore || (isPassage(insert) && isGone(flat(insert), before))) {
          const removed = flat(from.slice(at, at + remove));
          const words = insert.trim();
          const start = at + shift + Math.max(0, insert.indexOf(words));
          undone.add(removed && !words ? `the removal of ${quote(removed)}` : quote(excerpt(to, start, words.length)));
        }
        shift += insert.length - remove;
      }
    }
  }
  return [...undone];
}
