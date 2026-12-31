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
interface Letters {
  row: string;
  /** For each word: where it starts in the row, and in the text. */
  rowAt: number[];
  textAt: number[];
}

function lettersOf(text: string, isSource = false): Letters {
  const rowAt: number[] = [];
  const textAt: number[] = [];
  const words: string[] = [];
  let length = 0;
  const read = (start: number, end: number) => {
    for (const { 0: word, index } of text.slice(start, end).matchAll(WORD)) {
      const lower = word.toLowerCase();
      rowAt.push(length);
      textAt.push(start + index);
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
  return { row: words.join(""), rowAt, textAt };
}

/** Where a letter of the row stands in the text. */
function placeOf({ rowAt, textAt }: Letters, at: number): number {
  let [low, high] = [0, rowAt.length - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (rowAt[middle]! <= at) low = middle;
    else high = middle - 1;
  }
  return rowAt.length === 0 ? 0 : textAt[low]! + at - rowAt[low]!;
}

function* placesOf(row: string, part: string): Generator<number> {
  for (let at = part ? row.indexOf(part) : -1; at >= 0; at = row.indexOf(part, at + 1)) yield at;
}

/** How many letters before `end` are the last ones of `before`. */
function sameBefore(row: string, end: number, before: string): number {
  let n = 0;
  while (n < before.length && n < end && row[end - 1 - n] === before[before.length - 1 - n]) n++;
  return n;
}

function sameAfter(row: string, start: number, after: string): number {
  let n = 0;
  while (n < after.length && start + n < row.length && row[start + n] === after[n]) n++;
  return n;
}

const least = <T>(all: Iterable<T>, costOf: (it: T) => number): T | undefined => {
  let best: T | undefined;
  let lowest = Infinity;
  for (const it of all) {
    const cost = costOf(it);
    if (cost < lowest) [best, lowest] = [it, cost];
  }
  return best;
};

/** Finds the words of a quote, or what stands in their place now. */
export function findQuote(text: string, { quote = "", before = "", after = "", near = 0 }: Quote): FoundQuote | null {
  const [wanted, left, right] = [quote, before, after].map((it) => lettersOf(it).row) as [string, string, string];
  if (!wanted) {
    const at = quote.trim() ? least(placesOf(text, quote.trim()), (it) => Math.abs(it / text.length - near)) : undefined;
    return at === undefined ? null : { from: at, to: at + quote.trim().length, isSame: true };
  }

  const plain = lettersOf(text);
  const source = lettersOf(text, true);
  const found = (letters: Letters, start: number, end: number, isSame: boolean): FoundQuote => {
    const from = placeOf(letters, start);
    return { from, to: end > start ? placeOf(letters, end - 1) + 1 : from, isSame };
  };
  const away = ({ row }: Letters, at: number) => Math.abs(at / Math.max(1, row.length) - near);

  const best = least(
    [plain, source].flatMap((letters) => {
      const places = [...placesOf(letters.row, wanted)];
      return places.map((at) => ({ letters, at }));
    }),
    ({ letters, at }) => {
      const { row } = letters;
      const end = at + wanted.length;
      const around = sameBefore(row, at, left) + sameAfter(row, end, right);
      const [from, to] = [placeOf(letters, at), placeOf(letters, end - 1) + 1];
      const isWhole = !/[\p{L}\p{N}]/u.test(`${text[from - 1] ?? ""}${text[to] ?? ""}`);
      // A few letters are the same by chance. Where it is counts more than they do.
      return -Math.floor(around / 8) - (isWhole ? 0.5 : 0) + away(letters, at) / 4;
    }
  );
  if (best) return found(best.letters, best.at, best.at + wanted.length, true);

  for (const letters of [source, plain]) {
    const { row } = letters;
    const gaps: Array<{ start: number; end: number }> = [];
    if (left.length + right.length < TELLING) break;
    for (const at of placesOf(row, left.slice(-TELLING))) {
      const start = at + Math.min(TELLING, left.length);
      const end = row.indexOf(right.slice(0, TELLING), start);
      if (right && end >= 0 && end - start <= 240 + 3 * wanted.length) gaps.push({ start, end });
    }
    const gap = least(gaps, ({ start, end }) => Math.abs(end - start - wanted.length) + away(letters, start));
    if (gap) return found(letters, gap.start, gap.end, false);
  }
  for (const letters of [source, plain]) {
    const nearest = (part: string) => (part.length < TELLING ? undefined : least(placesOf(letters.row, part), (at) => away(letters, at)));
    const start = nearest(wanted.slice(0, TELLING));
    if (start !== undefined) return found(letters, start, start + TELLING, false);
    const end = nearest(wanted.slice(-TELLING));
    if (end !== undefined) return found(letters, end, end + TELLING, false);
    const afterLeft = nearest(left.slice(-TELLING));
    if (afterLeft !== undefined) return found(letters, afterLeft + TELLING, afterLeft + TELLING, false);
    const beforeRight = nearest(right.slice(0, TELLING));
    if (beforeRight !== undefined) return found(letters, beforeRight, beforeRight, false);
  }
  return null;
}

/** What to keep of a passage, so that `findQuote` finds it again in a later version of the text. */
export function quoteAt(text: string, from: number, to: number): Required<Omit<Quote, "quote">> {
  return {
    before: text.slice(Math.max(0, from - CONTEXT), from),
    after: text.slice(to, to + CONTEXT),
    near: from / Math.max(1, text.length),
  };
}
