import type { AnnotationAnchor } from "./schemas.js";
import { shorten } from "./text.js";

/** Words somebody points at. They can be in a text more than once, so what stands around them belongs to it. */
export interface Quote {
  /** Only the beginning of a long passage, and then it ends with "…". */
  quote?: string | undefined;
  before?: string | undefined;
  after?: string | undefined;
  /** About where in the text they were, from 0 (its start) to 1 (its end). */
  near?: number | undefined;
}

export interface FoundQuote {
  from: number;
  to: number;
  /** False if the words were changed since, and only their surroundings told where they had been. */
  isSame: boolean;
  /** False if there are several such places, and nothing but the distance told which of them was meant. */
  isClear: boolean;
}

export const MAX_QUOTE = 500;
/** How much of the text on either side is kept with a quote. */
const CONTEXT = 80;
/** So many letters in a row are hardly ever the same by chance. */
const TELLING = 24;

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

  /** Where a letter of the row stands in the text. */
  placeOf(at: number): number {
    let [low, high] = [0, this.rowAt.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.rowAt[middle]! <= at) low = middle;
      else high = middle - 1;
    }
    return (this.textAt[low] ?? 0) + at - (this.rowAt[low] ?? 0);
  }

  passage(start: number, end: number): { from: number; to: number } {
    const from = this.placeOf(start);
    return { from, to: end > start ? this.placeOf(end - 1) + 1 : from };
  }
}

/** A text as it is, and as its source if it is one. */
function readingsOf(text: string): Letters[] {
  const [plain, bare] = [new Letters(text), new Letters(text, true)];
  return bare.row === plain.row ? [plain] : [plain, bare];
}

function* placesOf(row: string, part: string): Generator<number> {
  for (let at = part ? row.indexOf(part) : -1; at >= 0; at = row.indexOf(part, at + 1)) yield at;
}

/** How much of what stood on both sides of a passage is still there, in steps, because a few letters are the same by chance. */
function sameAround(row: string, start: number, end: number, before: string, after: string): number {
  let left = 0;
  while (left < Math.min(before.length, start) && row[start - 1 - left] === before[before.length - 1 - left]) left++;
  let right = 0;
  while (right < Math.min(after.length, row.length - end) && row[end + right] === after[right]) right++;
  return Math.floor((left + right) / 8);
}

/** Where a long passage ends, of which the quote has only the beginning: before what followed it. */
function endOfPassage(row: string, from: number, after: string): number {
  const next = after.slice(0, TELLING);
  return Math.max(from, next.length < TELLING ? row.lastIndexOf(next) : row.indexOf(next, from));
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

function find(text: string, readings: Letters[], { quote = "", before = "", after, near = 0 }: Quote): FoundQuote | null {
  const away = (from: number) => Math.abs(from / Math.max(1, text.length) - near);
  const wanted = readingsOf(quote).flatMap(({ row }) => row || []);
  if (!wanted.length) {
    const signs = quote.trim();
    const places = [...placesOf(text, signs)];
    const from = best(places, away);
    return from === undefined ? null : { from, to: from + signs.length, isSame: true, isClear: places.length === 1 };
  }

  const left = new Letters(before, true).row;
  const right = new Letters(after ?? "", true).row;
  for (const words of wanted) {
    const places = readings.flatMap((letters) =>
      [...placesOf(letters.row, words)].map((start) => {
        const end = start + words.length;
        return { letters, start, end, ...letters.passage(start, end), around: sameAround(letters.row, start, end, left, right) };
      })
    );
    const place = best(places, ({ from, to, around }) => {
      const isPartOfWord = LETTER.test(text[from - 1] ?? "") || LETTER.test(text[to] ?? "");
      return -around + (isPartOfWord ? 0.5 : 0) + away(from) / 4;
    });
    if (!place) continue;
    const { letters, start, end, from, to, around } = place;
    const isCut = quote.endsWith("…") && after !== undefined;
    return {
      from,
      to: isCut ? letters.passage(start, endOfPassage(letters.row, end, right)).to : to,
      isSame: true,
      isClear: !places.some((it) => it.from !== from && it.around >= around),
    };
  }

  // The words were changed. What stood on both sides of them tells where they had been,
  const start = left.slice(-TELLING);
  const end = right.slice(0, TELLING);
  const { length } = wanted[0]!;
  if (start && end && start.length + end.length >= TELLING) {
    for (const letters of readings) {
      const gaps: Array<{ from: number; to: number; change: number }> = [];
      for (const at of placesOf(letters.row, start)) {
        const from = at + start.length;
        const to = letters.row.indexOf(end, from);
        if (to >= 0 && to - from <= 240 + 3 * length) gaps.push({ ...letters.passage(from, to), change: Math.abs(to - from - length) });
      }
      const gap = best(gaps, (it) => it.change + away(it.from));
      if (gap) return { from: gap.from, to: gap.to, isSame: false, isClear: gaps.length === 1 };
    }
  }
  // or a part of them, or what stood on one side.
  const parts: Array<[part: string, isGone: boolean]> = [
    [wanted[0]!.slice(0, TELLING), false],
    [wanted[0]!.slice(-TELLING), false],
    [start, true],
    [end, true],
  ];
  for (const [part, isGone] of parts) {
    if (part.length < TELLING) continue;
    for (const letters of readings) {
      const passages = [...placesOf(letters.row, part)].map((at) => letters.passage(at, at + part.length));
      const passage = best(passages, ({ from }) => away(from));
      if (!passage) continue;
      const at = part === start ? passage.to : passage.from;
      return { ...(isGone ? { from: at, to: at } : passage), isSame: false, isClear: passages.length === 1 };
    }
  }
  return null;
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
export function quoteAt(text: string, from: number, to: number): Required<{ [K in keyof Quote]: NonNullable<Quote[K]> }> {
  const words = text.slice(from, to);
  const start = from + words.length - words.trimStart().length;
  const quote = words.trim();
  const end = start + quote.length;
  // In a source there can be a long address in between, that nobody sees in the finished text.
  const bare = (part: string) => part.replace(MARKUP, "");
  return {
    quote: shorten(quote, MAX_QUOTE),
    before: bare(text.slice(Math.max(0, start - 10 * CONTEXT), start)).slice(-CONTEXT),
    after: bare(text.slice(end, end + 10 * CONTEXT)).slice(0, CONTEXT),
    near: start / Math.max(1, text.length),
  };
}

/** The words that a comment is about. Before 0.9 one only knew how far down the page they were. */
export const quoteOf = ({ quote, before, after, near, yPct = 0 }: AnnotationAnchor): Quote => ({
  quote,
  before,
  after,
  near: near ?? yPct / 100,
});
