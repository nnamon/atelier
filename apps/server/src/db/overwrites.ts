import { lookUp, textSplices } from "@atelier/shared";

type Files = Record<string, string>;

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
/*
 * The check runs inside a write transaction and blocks the server. These limits keep it to about 0.1 s. They count
 * characters: of an artifact, of its changed lines, and of all texts searched. Changes beyond them are not checked.
 */
const MAX_TEXT = 2_000_000;
const MAX_CHANGED = 200_000;
const MAX_SEARCHED = 100_000_000;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const allText = (files: Files) => flat(Object.values(files).join("\n"));
const lengthOf = (files: Files) => Object.values(files).reduce((sum, text) => sum + text.length, 0);
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const isPassage = (text: string) => text.trim().length >= MIN_PASSAGE || /^\n|\n$/.test(text);

const quote = (text: string) => `"${text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE).trimEnd()}…` : text}"`;

/** The total length of the lines of `text` that `other` doesn't have. */
function lengthOfNewLines(text: string, other: string): number {
  const known = new Set(other.split("\n"));
  return text.split("\n").reduce((sum, line) => sum + (known.has(line) ? 0 : line.length), 0);
}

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

  constructor(texts: string[]) {
    this.words = new Set(wordsOf(texts.join("\n")));
    this.text = [...this.words].join("\n");
  }

  /** Whether a word is one of them, or a part of one. */
  has(word: string): boolean {
    return this.words.has(word) || this.text.includes(word);
  }
}

/**
 * Human edits since `before` that `next` would undo. That happens when an agent rewrites a whole file from a copy that is
 * older than the edit: the copy still has the old text in that place, or lacks a passage that was added.
 */
export function undoneBy(next: Files, current: Files, before: Files): string[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(current)])];
  const changed = paths.filter((path) => lookUp(before, path) !== lookUp(current, path));
  if (changed.length === 0 || [next, current, before].some((files) => lengthOf(files) > MAX_TEXT)) return [];

  const now = allText(current);
  const then = allText(next);
  const undone = new Set<string>();
  let old: Vocabulary | undefined;
  let left: Vocabulary | undefined;
  let inChangedLines = 0;
  let searched = 0;

  const isOnlyIn = (text: string, other: string, passage: string) => {
    const start = passage.slice(0, MAX_PASSAGE);
    searched += text.length + other.length;
    return text.includes(start) && !other.includes(start);
  };

  /** Whether none of the words that came with a passage are left. Then it wasn't put in other ones either. */
  const isGone = (passage: string) => {
    if (!isOnlyIn(now, then, passage)) return false;
    old ??= new Vocabulary(changed.map((path) => lookUp(before, path) ?? ""));
    left ??= new Vocabulary(Object.values(next));
    let ownWords = 0;
    for (const word of new Set(wordsOf(passage))) {
      searched += old.text.length;
      if (old.has(word)) continue;
      searched += left.text.length;
      if (left.has(word)) return false;
      if (++ownWords === MAX_OWN_WORDS) break;
    }
    return ownWords > 0;
  };

  for (const path of changed) {
    const [from, to] = [before, current].map((files) => lookUp(files, path) ?? "") as [string, string];
    inChangedLines += lengthOfNewLines(to, from);
    if (inChangedLines > MAX_CHANGED) break;
    let shift = 0;
    for (const { at, remove, insert } of textSplices(from, to)) {
      if (searched > MAX_SEARCHED || undone.size === MAX_UNDONE) return [...undone];
      const place = flat(from.slice(Math.max(0, at - CONTEXT), at + remove + CONTEXT));
      if (isOnlyIn(then, now, place) || (isPassage(insert) && isGone(flat(insert)))) {
        const removed = flat(from.slice(at, at + remove));
        const words = insert.trim();
        const start = at + shift + Math.max(0, insert.indexOf(words));
        undone.add(removed && !words ? `the removal of ${quote(removed)}` : quote(excerpt(to, start, words.length)));
      }
      shift += insert.length - remove;
    }
  }
  return [...undone];
}
