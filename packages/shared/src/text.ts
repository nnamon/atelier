import { matchItems, tokenizeInline } from "./diff.js";
import { lookUp } from "./files.js";

type Files = Record<string, string>;

export function hasSameFiles(a: Files, b: Files): boolean {
  const paths = Object.keys(a);
  return paths.length === Object.keys(b).length && paths.every((path) => a[path] === b[path]);
}

/**
 * Text as it is stored and edited: `\n` line ends and no byte order mark. The editors count a line end as one character,
 * so with `\r\n` every edit would land a little further off with each line.
 */
export function normalizeText(text: string): string {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, "\n");
}

/** Escape codes for colours are common in logs. The last five mean nothing in windows-1252. */
const NOT_IN_TEXT = /[\0-\x08\x0e-\x1a\x1c-\x1f\x7f\x81\x8d\x8f\x90\x9d]/;

/**
 * The text in a file, or null if that is not what is in it. Besides UTF-8 it knows what programs on Windows still write:
 * UTF-16, windows-1252, and whatever a web page says that it is in.
 */
export function decodeText(bytes: Uint8Array): string | null {
  const decode = (encoding: string) => {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  };
  const mark = (bytes[0] ?? 0) * 256 + (bytes[1] ?? 0);
  if (mark === 0xfffe || mark === 0xfeff) return decode(mark === 0xfffe ? "utf-16le" : "utf-16be");
  if (bytes.includes(0)) return null;
  const text = decode("utf-8");
  if (text !== null) return text;

  const loose = new TextDecoder().decode(bytes);
  const broken = loose.match(/\ufffd/g)?.length ?? 0;
  const fine = loose.match(/[^\0-\x7f\ufffd]/g)?.length ?? 0;
  // Meant to be UTF-8, and damaged.
  if (fine >= broken) return null;
  const legacy = decode("windows-1252");
  if (legacy === null || NOT_IN_TEXT.test(legacy)) return null;
  const said = legacy.slice(0, 1024).match(/(?:charset|encoding)\s*=\s*["']?\s*([\w-]+)/i)?.[1];
  return (said && decode(said)) || legacy;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10_240 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${(n / 1024 ** 3).toFixed(1).replace(/\.0$/, "")} GB`;
}

/** The first or last characters of a text, without splitting a surrogate pair. */
export const firstChars = (text: string, maxChars: number): string => text.slice(0, maxChars).replace(/[\ud800-\udbff]$/, "");
export const lastChars = (text: string, maxChars: number): string => text.slice(-maxChars).replace(/^[\udc00-\udfff]/, "");

/** Cuts a text off with "…" if it is too long, but not in the middle of a character. */
export const shorten = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${firstChars(text, maxChars - 1)}…`;

/** The beginning of a text, up to the end of a line unless that would leave out more than half. */
export function firstLines(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const end = text.lastIndexOf("\n", maxChars);
  return text.slice(0, end > maxChars / 2 ? end : maxChars);
}

/** Replaces `remove` characters at `at` with `insert`. */
export interface Splice {
  at: number;
  remove: number;
  insert: string;
}

interface Gap {
  at: number;
  removed: string;
  added: string;
}

/** What differs between the matching pieces of two texts. */
function gapsBetween(from: string[], to: string[], start: number): Gap[] {
  const gaps: Gap[] = [];
  let at = start;
  let i = 0;
  let j = 0;
  for (const [ai, bi] of [...matchItems(from, to), [from.length, to.length] as const]) {
    const removed = from.slice(i, ai).join("");
    const added = to.slice(j, bi).join("");
    if (removed || added) gaps.push({ at, removed, added });
    at += removed.length + (from[ai]?.length ?? 0);
    i = ai + 1;
    j = bi + 1;
  }
  return gaps;
}

/** Below this share of common text, two passages are different ones that happen to use some of the same words. */
const MIN_SIMILARITY = 0.4;
/** Comparing word by word takes too long in a passage of more characters than this. */
const MAX_PASSAGE = 100_000;

/** The words that changed in a passage, or the whole passage if little of it is left. */
function changedWords(gap: Gap): Gap[] {
  if (!gap.removed || !gap.added || gap.removed.length + gap.added.length > MAX_PASSAGE) return [gap];
  const words = gapsBetween(tokenizeInline(gap.removed), tokenizeInline(gap.added), gap.at);
  const kept = gap.removed.length - words.reduce((sum, word) => sum + word.removed.length, 0);
  return kept / Math.max(gap.removed.length, gap.added.length) < MIN_SIMILARITY ? [gap] : words;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function withoutCommonEnds({ at, removed, added }: Gap): Splice {
  const shorter = Math.min(removed.length, added.length);
  let head = 0;
  while (head < shorter && removed.charCodeAt(head) === added.charCodeAt(head)) head++;
  // Half an emoji is not a character: cutting one in two would leave replacement marks behind.
  if (head > 0 && isHighSurrogate(removed.charCodeAt(head - 1))) head--;
  let tail = 0;
  while (
    tail < shorter - head &&
    removed.charCodeAt(removed.length - 1 - tail) === added.charCodeAt(added.length - 1 - tail)
  ) {
    tail++;
  }
  if (tail > 0 && isLowSurrogate(removed.charCodeAt(removed.length - tail))) tail--;
  return { at: at + head, remove: removed.length - head - tail, insert: added.slice(head, added.length - tail) };
}

/**
 * The replacements that turn `from` into `to`: in order, with positions in `from`, and as small as is useful. A cursor or
 * a concurrent edit anywhere between them stays where it is.
 */
export function textSplices(from: string, to: string): Splice[] {
  if (from === to) return [];
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return gapsBetween(lines(from), lines(to), 0).flatMap(changedWords).map(withoutCommonEnds);
}

/** Any text that is edited in place, such as a `Y.Text`. */
export interface EditableText {
  toString(): string;
  insert(at: number, text: string): void;
  delete(at: number, length: number): void;
}

/** Makes `target` read `next` while touching as little of it as possible. */
export function replaceText(target: EditableText, next: string): void {
  for (const { at, remove, insert } of textSplices(target.toString(), next).reverse()) {
    if (remove > 0) target.delete(at, remove);
    if (insert) target.insert(at, insert);
  }
}

/** Makes a set of editable files, such as a `Y.Map` of `Y.Text`s, hold exactly `files`. */
export function replaceFiles<T extends EditableText>(
  texts: { get(path: string): T | undefined; set(path: string, text: T): unknown; delete(path: string): unknown; keys(): Iterable<string> },
  files: Files,
  create: (content: string) => T
): void {
  for (const [path, content] of Object.entries(files)) {
    const text = texts.get(path);
    if (text) replaceText(text, content);
    else texts.set(path, create(content));
  }
  for (const path of [...texts.keys()]) {
    if (!Object.hasOwn(files, path)) texts.delete(path);
  }
}

/** `base` between two positions after the given replacements, which all lie between them. */
function spliced(base: string, start: number, end: number, splices: Splice[]): string {
  let out = "";
  let at = start;
  for (const splice of splices) {
    out += base.slice(at, splice.at) + splice.insert;
    at = splice.at + splice.remove;
  }
  return out + base.slice(at, end);
}

/** One place that both sides changed. */
function settle(mine: string, theirs: string, isInsertOnly: boolean): string {
  if (mine.includes(theirs)) return mine;
  if (theirs.includes(mine)) return theirs;
  return isInsertOnly ? theirs + mine : mine;
}

/**
 * Merges two versions of `base`. Changes in different places are all kept. Where both changed the same place `mine` wins,
 * unless one of them contains the other or both only added something.
 */
export function mergeText(base: string, mine: string, theirs: string): string {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const own = textSplices(base, mine);
  const other = textSplices(base, theirs);
  let out = "";
  let at = 0;
  let i = 0;
  let j = 0;
  while (i < own.length || j < other.length) {
    const firstOwn = i;
    const firstOther = j;
    const start = Math.min(own[i]?.at ?? Infinity, other[j]?.at ?? Infinity);
    let end = start;
    const isHere = (splice?: Splice) => splice !== undefined && (splice.at === start || splice.at < end);
    // Changes that overlap, directly or through one on the other side, are settled together.
    while (isHere(own[i]) || isHere(other[j])) {
      const { at: from, remove } = isHere(own[i]) ? own[i++]! : other[j++]!;
      end = Math.max(end, from + remove);
    }
    const ownText = spliced(base, start, end, own.slice(firstOwn, i));
    const otherText = spliced(base, start, end, other.slice(firstOther, j));
    out += base.slice(at, start);
    if (firstOwn === i) out += otherText;
    else if (firstOther === j) out += ownText;
    else out += settle(ownText, otherText, start === end);
    at = end;
  }
  return out + base.slice(at);
}

/** `mergeText` for a set of files. A file deleted on one side comes back only if the other side changed it. */
export function mergeFiles(base: Files, mine: Files, theirs: Files): Files {
  const merged: Files = {};
  for (const path of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const [was, own, other] = [base, mine, theirs].map((files) => lookUp(files, path));
    if (own !== undefined && other !== undefined) merged[path] = mergeText(was ?? "", own, other);
    else if ((own ?? other) !== was) merged[path] = (own ?? other)!;
  }
  return merged;
}
