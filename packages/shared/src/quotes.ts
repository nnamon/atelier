import type { AnnotationAnchor } from "./schemas.js";
import { firstChars, lastChars, shorten } from "./text.js";

/** Words somebody points at. They can be in a text more than once, so what stands around them belongs to it. */
export interface Quote {
  /** Only the beginning of a long passage, and then it ends with "…". */
  quote?: string | undefined;
  /** How many letters and digits all of a long passage has. */
  length?: number | undefined;
  before?: string | undefined;
  after?: string | undefined;
  /** About where in the text they were, from 0 (its start) to 1 (its end). */
  near?: number | undefined;
}

/** Where a part of a text begins and ends. */
export interface Passage {
  from: number;
  to: number;
}

export interface FoundQuote extends Passage {
  /** False if the words were changed since, and only their surroundings told where they had been. */
  isSame: boolean;
  /** False if there are several such places, and nothing but the distance told which of them was meant. */
  isClear: boolean;
}

export const MAX_QUOTE = 500;
/** Longer selectors and tag names are rejected: a truncated one would match something else, or nothing. */
export const MAX_SELECTOR = 2000;
export const MAX_TAG_NAME = 60;
/** How much of the text on either side is kept with a quote. */
const CONTEXT = 80;
/** So many letters in a row are hardly ever the same by chance. */
const TELLING = 24;
/** Fewer are enough to recognise words that aren't at their old place anymore. */
const MOVED = 16;
/** The words and their surroundings are looked for in parts of this length, each beginning in the middle of the one before. */
const PART = 12;
/** So many of the parts together are as many letters as are telling. */
const MIN_PARTS = 3;
/** How much may have been added or taken away between two parts that belong together. */
const SLACK = 120;
/** So many places of the same part are looked at, to either side of where it was. */
const MAX_PLACES = 32;

const WORD = /[\p{L}\p{N}]+/gu;
const LETTER = /[\p{L}\p{N}]/u;

/** What the source of a text has and the text itself doesn't: tags, addresses of links, marks of lists, names of characters. */
const MARKUP = new RegExp(
  [
    /<!--[\s\S]*?-->/,
    /<\/?[a-z][^<>]*>/,
    /\]\((?:[^()\n]|\([^()\n]*\))*\)/,
    /\]\[[^\]\n]*\]/,
    /\[\[[^\]|\n]+\|/,
    /^[ \t>]*(?:`{3,}|~{3,}).*/,
    /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ x]\][ \t])?/,
    /&#?\w+;/,
    // The beginning of a long passage can end within a link or a tag.
    /(?:\]\([^()\n]*|\[\[[^\]|\n]*|<\/?[a-z][^<>]*|&#?\w*)…(?![^])/,
  ]
    .map((it) => it.source)
    .join("|"),
  "gim"
);

/** The letters and digits of a text in one row. Spaces, punctuation and the marks of Markdown differ between a text and its source. */
class Letters {
  readonly row: string;
  /** For each word: where it starts in the row, and in the text. */
  private readonly rowAt: number[] = [];
  private readonly textAt: number[] = [];

  constructor(text: string, isSource = false) {
    const words: string[] = [];
    let length = 0;
    const read = (start: number, end: number) => {
      for (const { 0: word, index } of text.slice(start, end).matchAll(WORD)) {
        const lower = word.toLowerCase();
        this.rowAt.push(length);
        this.textAt.push(start + index);
        words.push(lower.length === word.length ? lower : word);
        length += word.length;
      }
    };
    let done = 0;
    if (isSource) {
      for (const { 0: mark, index } of text.matchAll(MARKUP)) {
        read(done, index);
        done = index + mark.length;
      }
    }
    read(done, text.length);
    this.row = words.join("");
  }

  /** Which word a place belongs to, or comes after, by where the words start. */
  private wordAt(place: number, starts = this.rowAt): number {
    let [low, high] = [0, starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle]! <= place) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** Where a letter of the row stands in the text. */
  placeOf(at: number): number {
    const word = this.wordAt(at);
    return (this.textAt[word] ?? 0) + at - (this.rowAt[word] ?? 0);
  }

  /** How many letters stand before a place in the text. */
  before(place: number): number {
    const word = this.wordAt(place, this.textAt);
    const inWord = Math.max(0, place - (this.textAt[word] ?? 0));
    return Math.min((this.rowAt[word] ?? 0) + inWord, this.rowAt[word + 1] ?? this.row.length);
  }

  passage(start: number, end: number): Passage {
    const from = this.placeOf(start);
    return { from, to: end > start ? this.placeOf(end - 1) + 1 : from };
  }

  /** A part of the row without the words that are only half in it, or with all of them. */
  wholeWords(start: number, end: number, isWider: boolean): [start: number, end: number] {
    if (end <= start) return [start, end];
    const [first, last] = [this.wordAt(start), this.wordAt(end - 1)];
    const startOf = (word: number) => this.rowAt[word] ?? this.row.length;
    const from = isWider || startOf(first) === start ? startOf(first) : startOf(first + 1);
    const to = isWider || startOf(last + 1) === end ? startOf(last + 1) : startOf(last);
    return from < to ? [from, to] : [start, end];
  }
}

/** A text as it is, and as its source if it is one. */
function readingsOf(text: string): Letters[] {
  const [plain, bare] = [new Letters(text), new Letters(text, true)];
  return bare.row === plain.row ? [plain] : [plain, bare];
}

function* placesOf(row: string, part: string, from = 0): Generator<number> {
  for (let at = part ? row.indexOf(part, from) : -1; at >= 0; at = row.indexOf(part, at + 1)) yield at;
}

/** How many letters on both sides of a passage are still the same. */
function sameAround(row: string, start: number, end: number, before: string, after: string): number {
  let left = 0;
  while (left < Math.min(before.length, start) && row[start - 1 - left] === before[before.length - 1 - left]) left++;
  let right = 0;
  while (right < Math.min(after.length, row.length - end) && row[end + right] === after[right]) right++;
  return left + right;
}

/** The most letters in a row that are left of some words, if that's half of them. */
function restOf(words: string, row: string): [start: number, end: number] | undefined {
  let found: [number, number] | undefined;
  let length = Math.max(4, Math.ceil(words.length / 2));
  for (let start = 0; start + length <= words.length; start++) {
    for (let at; start + length <= words.length && (at = row.indexOf(words.slice(start, start + length))) >= 0; length++) {
      found = [at, at + length];
    }
  }
  return found;
}

/** All of a long passage, of which only the beginning was found: up to what followed it. `letters` are those without markup. */
function wholePassage(letters: Letters, { from, to }: Passage, after: string, length?: number): Passage {
  const { row } = letters;
  const [start, quoted] = [letters.before(from), letters.before(to)];
  const next = after.slice(0, TELLING);
  // The same can follow several parts of it, such as the rows of a table.
  const last = length === undefined ? quoted : Math.max(quoted, Math.min(row.length, start + length));
  const costOf = (at: number) => Math.abs(at - last) / SLACK - Math.floor(sameAround(row, at, at, "", after) / 8);
  const end = next ? best(placesOf(row, next, quoted), costOf) ?? last : row.length;
  return { from, to: letters.passage(start, end).to };
}

function best<T>(all: Iterable<T>, costOf: (it: T) => number): T | undefined {
  let found: T | undefined;
  let lowest = Infinity;
  for (const it of all) {
    const cost = costOf(it);
    if (cost < lowest) [found, lowest] = [it, cost];
  }
  return found;
}

/** Where the words had been, going by what is left of them and of the text around them. */
interface Area {
  letters: Letters;
  /** How many of the parts are here. */
  count: number;
  /** Where the words would begin, as far as most of the parts can tell. */
  middle: number;
  /** What is left of the text before the words ends here, and what is left of the text after them begins here. */
  after?: number;
  before?: number;
  /** What is left of the words. */
  rest?: { start: number; end: number };
  isClear: boolean;
}

function findArea(letters: Letters, left: string, words: string, right: string, near: number): Area | undefined {
  const { row } = letters;
  const all = left + words + right;
  const middle = Math.round(near * row.length);
  /** Where a part is, and where the words would begin then. */
  const found: Array<{ part: number; at: number; start: number }> = [];
  for (let part = 0; part + PART <= all.length; part += PART / 2) {
    const text = all.slice(part, part + PART);
    const places: number[] = [];
    for (let at = row.indexOf(text, middle); at >= 0 && places.length < MAX_PLACES; at = row.indexOf(text, at + 1)) places.push(at);
    const later = places.length;
    for (let end = middle; end > 0 && places.length < later + MAX_PLACES; end = places.at(-1)!) {
      const at = row.lastIndexOf(text, end - 1);
      if (at < 0) break;
      places.push(at);
    }
    for (const at of places) found.push({ part, at, start: at - part + left.length });
  }
  found.sort((a, b) => a.start - b.start);

  // The parts that are close to each other, and as many different ones as possible.
  const counts = new Map<number, number>();
  let [low, first, last, count, lowestCost] = [0, 0, -1, 0, Infinity];
  found.forEach(({ part, start }, high) => {
    counts.set(part, (counts.get(part) ?? 0) + 1);
    for (; start - found[low]!.start > SLACK; low++) {
      const { part } = found[low]!;
      const left = counts.get(part)! - 1;
      if (left) counts.set(part, left);
      else counts.delete(part);
    }
    const cost = Math.abs(start - middle) / row.length - counts.size;
    if (cost < lowestCost) [first, last, count, lowestCost] = [low, high, counts.size, cost];
  });
  if (count < MIN_PARTS) return;

  const here = found.slice(first, last + 1);
  const wordsAt = here[here.length >> 1]!.start;
  const elsewhere = new Map<number, Set<number>>();
  for (const { part, start } of found) {
    if (Math.abs(start - wordsAt) <= 2 * SLACK) continue;
    const block = Math.floor(start / SLACK);
    elsewhere.set(block, (elsewhere.get(block) ?? new Set()).add(part));
  }

  const end = left.length + words.length;
  const closest = (parts: typeof here, distance: (part: number) => number) =>
    best(parts, ({ part, start }) => distance(part) + Math.abs(start - wordsAt) / (2 * SLACK));
  const former = closest(here.filter(({ part }) => part + PART <= left.length), (part) => left.length - part);
  let after = former && former.at + PART;
  for (let i = former ? former.part + PART : left.length; i < left.length && row[after!] === left[i]; i++) after!++;
  const next = closest(here.filter(({ part }) => part >= end), (part) => part - end);
  let before = next?.at;
  for (let i = next ? next.part - end : 0; i > 0 && row[before! - 1] === right[i - 1]; i--) before!--;
  const own = here.filter(({ part }) => part >= left.length && part + PART <= end).map(({ at }) => at);
  return {
    letters,
    count,
    middle: wordsAt,
    after,
    before,
    rest: own.length ? { start: Math.min(...own), end: Math.max(...own) + PART } : undefined,
    isClear: [...elsewhere.values()].every(({ size }) => size < count),
  };
}

function find(text: string, readings: Letters[], { quote = "", length, before, after, near = 0 }: Quote): FoundQuote | null {
  const away = (from: number) => Math.abs(from / Math.max(1, text.length) - near);
  const wanted = readingsOf(quote).flatMap(({ row }) => row || []);
  if (!wanted.length) {
    const signs = quote.trim();
    const places = [...placesOf(text, signs)];
    const from = best(places, away);
    return from === undefined ? null : { from, to: from + signs.length, isSame: true, isClear: places.length === 1 };
  }

  const left = new Letters(before ?? "", true).row;
  const right = new Letters(after ?? "", true).row;
  /** Only the beginning of a long passage, so what stands after it isn't what follows the quote. */
  const isCut = quote.endsWith("…") && after !== undefined;
  const all = (passage: Passage) => (isCut ? wholePassage(readings.at(-1)!, passage, right, length) : passage);
  const places = wanted.map((words) =>
    readings.flatMap((letters) =>
      [...placesOf(letters.row, words)].map((start) => {
        const end = start + words.length;
        return { letters, start, end, ...letters.passage(start, end), around: sameAround(letters.row, start, end, left, isCut ? "" : right) };
      })
    )
  ).find((it) => it.length > 0) ?? [];
  type Place = (typeof places)[number];
  const isPartOfWord = ({ from, to }: Place) => LETTER.test(text[from - 1] ?? "") || LETTER.test(text[to] ?? "");
  const same = ({ from, to }: Place, isClear: boolean): FoundQuote => ({ ...all({ from, to }), isSame: true, isClear });

  // A few letters around it are the same by chance.
  const costOf = (it: Place) => (isPartOfWord(it) ? 0.5 : 0) - Math.floor(it.around / 8);
  const nearest = best(places, (it) => costOf(it) + away(it.from) / 4);
  const isOnly = !places.some((it) => it.from !== nearest!.from && it.around >= nearest!.around);
  const known = left.length + (isCut ? 0 : right.length);
  if (nearest && (nearest.around === known || known < TELLING)) return same(nearest, isOnly);

  const words = wanted[0]!;
  const area = best(
    readings.flatMap((letters) => findArea(letters, left, words, isCut ? "" : right, near) ?? []),
    ({ count }) => -count
  );
  /** The words, and as many letters right next to them as are still the same. */
  const inARow = nearest ? words.length + nearest.around : 0;
  if (area) {
    const { letters, count, middle, after, before, rest, isClear } = area;
    const first = after ?? (before ?? middle) - words.length - SLACK;
    const last = before ?? (after ?? middle) + words.length + SLACK;
    const inside = places.filter((it) => it.letters === letters && it.start >= first && it.end <= last);
    const place = best(inside, (it) => costOf(it) + Math.abs(it.start - middle) / SLACK);
    if (place) return same(place, isClear);
    // If nothing is between their neighbours now, or only one of those is still there, the words may be elsewhere.
    const isReplaced = after !== undefined && before !== undefined && before > after;
    if (inARow < (isReplaced ? Math.max(TELLING, (count * PART) / 2) : MOVED)) {
      const from = after ?? rest?.start ?? before ?? middle;
      const [start, end] = letters.wholeWords(from, Math.max(from, before ?? rest?.end ?? from), false);
      if (isCut) return { ...all(letters.passage(start, end)), isSame: false, isClear };
      // Their neighbours were changed, too.
      const left = end - start > 1.5 * words.length ? restOf(words, letters.row.slice(start, end)) : undefined;
      const passage = left ? letters.wholeWords(start + left[0], start + left[1], true) : [start, end] as const;
      return { ...letters.passage(...passage), isSame: false, isClear };
    }
  }
  return nearest && inARow >= MOVED ? same(nearest, isOnly) : null;
}

/**
 * Finds quotes in a text, or in its source, or what stands in their place now. Reading a long text takes a while, so keep
 * this for as long as the text stays the same.
 */
export function quoteFinder(text: string): (quote: Quote) => FoundQuote | null {
  let readings: Letters[] | undefined;
  return (quote) => find(text, (readings ??= readingsOf(text)), quote);
}

/** What to keep of a passage, so that it can be found again in a later version of the text. */
export function quoteAt(text: string, from: number, to: number): { quote: string; length?: number; before: string; after: string; near: number } {
  const words = text.slice(from, to);
  const start = from + words.length - words.trimStart().length;
  const quote = words.trim();
  const end = start + quote.length;
  // In a source there can be a long address in between, that nobody sees in the finished text.
  const bare = (part: string) => part.replace(MARKUP, "");
  return {
    quote: shorten(quote, MAX_QUOTE),
    ...(quote.length > MAX_QUOTE ? { length: new Letters(quote, true).row.length } : {}),
    before: lastChars(bare(text.slice(Math.max(0, start - 10 * CONTEXT), start)), CONTEXT),
    after: firstChars(bare(text.slice(end, end + 10 * CONTEXT)), CONTEXT),
    near: start / Math.max(1, text.length),
  };
}

/** The words that a comment is about. Before 0.9 one only knew how far down the page they were. */
export const quoteOf = ({ quote, length, before, after, near, yPct = 0 }: AnnotationAnchor): Quote => ({
  quote,
  length,
  before,
  after,
  near: near ?? yPct / 100,
});
