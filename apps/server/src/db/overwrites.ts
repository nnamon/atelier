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
/** The beginning of a long passage is enough to find it by. */
const MAX_PASSAGE = 1_000;
const MAX_OWN_WORDS = 50;
/** Nobody reads a longer list. */
const MAX_UNDONE = 6;
const MAX_QUOTE = 120;
/**
 * Everybody waits while this searches: about half a second for this many characters. So in a very large text the oldest
 * of very many changes are left out.
 */
const MAX_SEARCHED = 1_000_000_000;
/** How much longer it takes to compare two texts than to search them. */
const COMPARING = 10;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const allText = (files: Files) => flat(Object.values(files).join("\n"));
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const isPassage = (text: string) => text.trim().length >= MIN_PASSAGE || /^\n|\n$/.test(text);

const quote = (text: string) => `"${text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE).trimEnd()}…` : text}"`;

/** The line around a change, or as much of that as fits. */
function excerpt(text: string, at: number, length: number): string {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = text.indexOf("\n", at + length);
  return flat(text.slice(Math.max(lineStart, at - 2 * CONTEXT), Math.min(lineEnd < 0 ? Infinity : lineEnd, at + length + CONTEXT)));
}

/** The words of a text, to look for others in. */
class Vocabulary {
  private readonly words: Set<string>;
  readonly text: string;

  constructor(files: Files) {
    this.words = new Set(wordsOf(Object.values(files).join("\n")));
    this.text = [...this.words].join("\n");
  }

  /** Whether a word is one of them, or a part of one. */
  has(word: string): boolean {
    return this.words.has(word) || this.text.includes(word);
  }
}

/**
 * What people changed and `next` would undo. That happens when an agent writes a whole file from a copy that is older than
 * the change. Such a copy still has the place as it was, or nothing at all of a passage that somebody added.
 */
export function undoneBy(next: Files, current: Files, edits: Iterable<PersonalEdit>): string[] {
  const now = allText(current);
  const then = allText(next);
  const undone = new Set<string>();
  let left: Vocabulary | undefined;
  let searched = 0;

  const isOnlyIn = (text: string, other: string, passage: string) => {
    const start = passage.slice(0, MAX_PASSAGE);
    searched += text.length + other.length;
    return text.includes(start) && !other.includes(start);
  };

  /** Whether none of the words that came with a passage are left. Then it wasn't put in other ones either. */
  const isGone = (passage: string, old: () => Vocabulary) => {
    if (!isOnlyIn(now, then, passage)) return false;
    left ??= new Vocabulary(next);
    let ownWords = 0;
    for (const word of new Set(wordsOf(passage))) {
      searched += old().text.length;
      if (old().has(word)) continue;
      searched += left.text.length;
      if (left.has(word)) return false;
      if (++ownWords === MAX_OWN_WORDS) break;
    }
    return ownWords > 0;
  };

  for (const { before, after } of edits) {
    let vocabulary: Vocabulary | undefined;
    const old = () => (vocabulary ??= new Vocabulary(before));
    for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const [from, to] = [before[path] ?? "", after[path] ?? ""];
      searched += COMPARING * (from.length + to.length);
      let shift = 0;
      for (const { at, remove, insert } of textSplices(from, to)) {
        if (searched > MAX_SEARCHED || undone.size === MAX_UNDONE) return [...undone];
        const place = flat(from.slice(Math.max(0, at - CONTEXT), at + remove + CONTEXT));
        if (isOnlyIn(then, now, place) || (isPassage(insert) && isGone(flat(insert), old))) {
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
