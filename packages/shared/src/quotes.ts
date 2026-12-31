/** Words somebody points at. They can be in a text more than once, so what stands around them belongs to it. */
export interface Quote {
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
}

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
    /!\[[^\]\n]*\]\([^)\n]*\)/,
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

function* placesOf(row: string, part: string): Generator<number> {
  for (let at = part ? row.indexOf(part) : -1; at >= 0; at = row.indexOf(part, at + 1)) yield at;
}

/** How many letters on both sides of a passage are what stood there before. */
function sameAround(row: string, start: number, end: number, before: string, after: string): number {
  let left = 0;
  while (left < Math.min(before.length, start) && row[start - 1 - left] === before[before.length - 1 - left]) left++;
  let right = 0;
  while (right < Math.min(after.length, row.length - end) && row[end + right] === after[right]) right++;
  return left + right;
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

/** Finds the words of a quote in a text or in its source, or what stands in their place now. */
export function findQuote(text: string, { quote = "", before = "", after = "", near = 0 }: Quote): FoundQuote | null {
  const away = (from: number) => Math.abs(from / Math.max(1, text.length) - near);
  const wanted = new Letters(quote).row;
  if (!wanted) {
    const from = best(placesOf(text, quote.trim()), away);
    return from === undefined ? null : { from, to: from + quote.trim().length, isSame: true };
  }

  const [left, right] = [new Letters(before).row, new Letters(after).row];
  const texts = [new Letters(text), new Letters(text, true)];
  const same = best(
    texts.flatMap((letters) =>
      [...placesOf(letters.row, wanted)].map((at) => ({
        ...letters.passage(at, at + wanted.length),
        around: sameAround(letters.row, at, at + wanted.length, left, right),
      }))
    ),
    ({ from, to, around }) => {
      const isPartOfWord = LETTER.test(text[from - 1] ?? "") || LETTER.test(text[to] ?? "");
      // A few letters are the same by chance. Then it counts more where it is.
      return -Math.floor(around / 8) + (isPartOfWord ? 0.5 : 0) + away(from) / 4;
    }
  );
  if (same) return { from: same.from, to: same.to, isSame: true };

  // The words were changed. What stood on both sides of them tells where they had been,
  const start = left.slice(-TELLING);
  const end = right.slice(0, TELLING);
  if (start && end && start.length + end.length >= TELLING) {
    for (const letters of texts) {
      const gaps: Array<{ from: number; to: number; length: number }> = [];
      for (const at of placesOf(letters.row, start)) {
        const from = at + start.length;
        const length = letters.row.indexOf(end, from) - from;
        if (length >= 0 && length <= 240 + 3 * wanted.length) gaps.push({ ...letters.passage(from, from + length), length });
      }
      const gap = best(gaps, (it) => Math.abs(it.length - wanted.length) + away(it.from));
      if (gap) return { from: gap.from, to: gap.to, isSame: false };
    }
  }
  // or a part of them, or what stood on one side.
  const parts: Array<[part: string, isGone: boolean]> = [
    [wanted.slice(0, TELLING), false],
    [wanted.slice(-TELLING), false],
    [start, true],
    [end, true],
  ];
  for (const [part, isGone] of parts) {
    if (part.length < TELLING) continue;
    for (const letters of texts) {
      const passages = [...placesOf(letters.row, part)].map((at) => letters.passage(at, at + part.length));
      const passage = best(passages, ({ from }) => away(from));
      if (!passage) continue;
      const at = part === start ? passage.to : passage.from;
      return { ...(isGone ? { from: at, to: at } : passage), isSame: false };
    }
  }
  return null;
}

/** What to keep of a passage, so that `findQuote` finds it again in a later version of the text. */
export function quoteAt(text: string, from: number, to: number): { before: string; after: string; near: number } {
  return {
    before: text.slice(Math.max(0, from - CONTEXT), from),
    after: text.slice(to, to + CONTEXT),
    near: from / Math.max(1, text.length),
  };
}
