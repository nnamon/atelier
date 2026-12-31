/** What the full-text index stores about an artifact, and what a search makes of it. */
import { firstLines } from "@atelier/shared";

/** Stands between the running text of an artifact and the words that follow without their context. */
const MARK = "\u001f";
/** Text that excerpts can come from. The index takes several times its size on the disk. */
const MAX_RUNNING_CHARS = 400_000;
/** Words from the rest of a long text. */
const MAX_WORDS_CHARS = 400_000;
/** Longer ones are not words, but data. */
const MAX_WORD_CHARS = 100;
const MAX_STRING_CHARS = 20_000;
const MAX_SCRIPT_CHARS = 2_000_000;
const EXCERPT_CHARS = 120;
const CONTEXT_CHARS = 40;
const MAX_PLACES = 20;

const isPage = (path: string) => /\.(html?|svg)$/i.test(path);
const isData = (path: string) => /\.(json|csv|tsv|jsonl|ndjson|xml|geojson|lock)$/i.test(path);
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
const isProse = (path: string) => /\.(txt|mmd)$/i.test(path) || isMarkdown(path) || isPage(path);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"' };
const charOf = (code: number) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ");

// Everything here takes time in proportion to the length of a text, also when a tag or a quote in it is never closed.

/** What a page has between its tags, and its scripts. */
function partsOf(html: string): { text: string; scripts: string } {
  const lower = html.toLowerCase();
  const text: string[] = [];
  const scripts: string[] = [];
  let at = 0;
  for (let from = 0; ; ) {
    const tag = html.indexOf("<", from);
    if (tag < 0) break;
    from = tag + 1;
    if (!/[a-z/!?]/.test(lower.charAt(from))) continue;
    const isComment = html.startsWith("!--", from);
    const end = html.indexOf(isComment ? "-->" : ">", from);
    if (end < 0) break;
    text.push(html.slice(at, tag));
    at = from = end + (isComment ? 3 : 1);

    const [, name] = /^(script|style)\b/.exec(lower.slice(tag + 1, tag + 8)) ?? [];
    if (!name) continue;
    const close = lower.indexOf(`</${name}`, at);
    if (name === "script") scripts.push(html.slice(at, close < 0 ? undefined : close));
    if (close < 0) return { text: text.join(" "), scripts: scripts.join("\n") };
    at = from = close;
  }
  text.push(html.slice(at));
  return { text: text.join(" "), scripts: scripts.join("\n") };
}

/** With the characters that `&amp;`, `&#39;` and the like stand for. */
export const withoutReferences = (html: string): string =>
  html
    .replace(/&#(\d{1,7});/g, (_, code: string) => charOf(Number(code)))
    .replace(/&#x([\da-f]{1,6});/gi, (_, code: string) => charOf(parseInt(code, 16)))
    .replace(/&([a-z]{2,8});/gi, (whole, name: string) => NAMED[name] ?? whole);

/** Without the signs for headings, code, strong words and tables. */
const withoutNotation = (markdown: string) =>
  markdown
    .replace(/^[ \t>]*#{1,6}[ \t]+|^(?=.*---)[ \t|:-]+$|^[ \t]*\||\|[ \t]*$|~{3,}|`+/gm, "")
    .replace(/(?<![\w*])\*\*(\S(?:[^\n\r*]*\S)?)\*\*(?![\w*])/g, "$1");

/** What a script may put on the page: everything it has in quotes, once. */
function stringsIn(script: string): string {
  const strings = new Set<string>();
  const end = Math.min(script.length, MAX_SCRIPT_CHARS);
  let hasTemplates = true;
  for (let at = 0; at < end; at++) {
    const quote = script[at]!;
    if (quote !== '"' && quote !== "'" && !(quote === "`" && hasTemplates)) continue;
    let to = at + 1;
    while (to < end && script[to] !== quote && (quote === "`" || script[to] !== "\n")) to += script[to] === "\\" ? 2 : 1;
    if (script[to] === quote) strings.add(script.slice(at + 1, Math.min(to, at + 1 + MAX_STRING_CHARS)));
    else if (quote === "`") {
      // Not the start of a string after all, and nothing after it is one either.
      hasTemplates = false;
      continue;
    }
    at = to;
  }
  return [...strings]
    .join("\n")
    .replace(/\\u([\da-f]{4})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\\([\s\S])/g, (_, char: string) => (/[nrt]/.test(char) ? " " : char));
}

/** One spelling for what looks the same, so that a search finds it however it was typed. */
export const plainText = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010\u2011]/g, "-")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\u00ad/g, "")
    .replace(/\u0130/g, "I");

/** The text of all files, starting with what people read. */
function readableText(files: Record<string, string>, entryFile: string): string {
  const prose: string[] = [];
  const code: string[] = [];
  const data: string[] = [];
  const paths = Object.keys(files).filter((path) => !/\.css$/i.test(path));
  for (const path of [entryFile, ...paths.filter((p) => p !== entryFile)]) {
    const text = (files[path] ?? "")
      .replace(/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g, " ")
      // The only letter that takes more room in lower case.
      .replace(/\u0130/g, "I");
    if (isPage(path)) {
      const page = partsOf(text);
      prose.push(withoutReferences(page.text));
      code.push(withoutReferences(partsOf(stringsIn(page.scripts)).text));
    } else {
      (isProse(path) ? prose : isData(path) ? data : code).push(isMarkdown(path) ? withoutNotation(text) : text);
    }
  }
  return plainText([...prose, ...code, ...data].join("\n"))
    .replaceAll(MARK, " ")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();
}

/** The words of a text that are not in `known` yet, as far as there is room. Numbers are left out. */
function moreWords(text: string, known: Set<string>): string[] {
  const words = new Set<string>();
  let room = MAX_WORDS_CHARS;
  const parts = [...new Set(text.split(/\s+/))].flatMap((part) =>
    part.length > MAX_WORD_CHARS ? part.split(/[^\p{L}\p{N}_-]+/u) : [part]
  );
  // Names like "A7" only when all real words have found their place.
  for (const isWanted of [/\p{L}{3}/u, /\p{L}/u]) {
    for (const word of parts) {
      if (word.length > MAX_WORD_CHARS || known.has(word) || words.has(word) || !isWanted.test(word)) continue;
      if ((room -= word.length + 1) < 0) return [...words];
      words.add(word);
    }
  }
  return [...words];
}

/** Some scripts have no spaces between words. There, any character may start one. */
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}";
const LETTER = "[\\p{L}\\p{N}]";
const WORD_START = new RegExp(`(?<!${LETTER})${LETTER}{1,2}`, "gu");
const UNSPACED_PAIR = new RegExp(`(?<=([${UNSPACED}]))(?=(${LETTER}?))`, "gu");

/** The first two characters of every word, and one-letter words. */
function wordStarts(words: string[]): string[] {
  const text = words.join(" ").toLowerCase();
  const starts = new Set(text.match(WORD_START));
  for (const [, first, second] of text.matchAll(UNSPACED_PAIR)) starts.add(first!).add(first! + second);
  return [...starts];
}

/**
 * What the index stores. It only finds three or more characters in a row, so with each start of a word comes the mark in
 * front of it: "ab" is found as mark, a, b.
 */
export function indexedText(files: Record<string, string>, entryFile: string): string {
  const text = readableText(files, entryFile);
  const running = firstLines(text, MAX_RUNNING_CHARS);
  const words = new Set(running.split(/\s+/));
  const more = moreWords(text.slice(running.length), words);
  return [running, ...wordStarts([...words, ...more]), more.join("\n")].join(MARK);
}

/** The words that a search looks for. */
export const searchTerms = (query: string): string[] =>
  plainText(query)
    .replace(/[\u001f`]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);

/** Too short for the index to find inside of a word. */
export const isShort = (term: string): boolean => [...term].length < 3;

/** How to ask the index for a term. */
export function indexQuery(term: string): string {
  const [, second, third] = term;
  const wanted = third !== undefined ? term : MARK + term + (second === undefined ? MARK : "");
  return `"${wanted.replaceAll('"', '""')}"`;
}

const isLetter = (char: string) => /[\p{L}\p{N}]/u.test(char);
const isUnspaced = (char: string) => new RegExp(`[${UNSPACED}]`, "u").test(char);

/** The first places where the index would find a term. Both are in lower case. */
function placesOf(text: string, term: string): number[] {
  const places: number[] = [];
  for (let at = text.indexOf(term); at >= 0 && places.length < MAX_PLACES; at = text.indexOf(term, at + 1)) {
    const isInside = isShort(term) && at > 0 && isLetter(text[at - 1]!) && !isUnspaced(term[0]!);
    if (!isInside) places.push(at);
  }
  return places;
}

/** Puts \u0001 and \u0002 around every find. */
function marked(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const finds = terms.flatMap((term) => placesOf(lower, term).map((at) => ({ at, end: at + term.length }))).sort((a, b) => a.at - b.at || b.end - a.end);
  let out = "";
  let done = 0;
  for (const { at, end } of finds) {
    if (at < done) continue;
    out += `${text.slice(done, at)}\u0001${text.slice(at, end)}\u0002`;
    done = end;
  }
  return (out + text.slice(done)).replaceAll("\n", " ");
}

/** The part of an indexed text that has the most of what somebody looks for. */
export function excerpt(indexed: string, query: string[]): string | undefined {
  const terms = query.map((term) => term.toLowerCase());
  const lower = indexed.toLowerCase();
  const markAt = indexed.indexOf(MARK);
  const end = markAt < 0 ? indexed.length : markAt;

  let best = { at: 0, found: 0 };
  for (const at of terms.flatMap((term) => placesOf(lower.slice(0, end), term))) {
    const near = lower.slice(at, Math.min(at + EXCERPT_CHARS, end));
    const found = terms.filter((term) => placesOf(near, term).length > 0).length;
    if (found > best.found || (found === best.found && at < best.at)) best = { at, found };
  }
  if (best.found === 0) {
    const words = indexed.slice(indexed.lastIndexOf(MARK) + 1).split("\n");
    const word = words.find((w) => terms.some((term) => w.toLowerCase().includes(term)));
    return word === undefined ? undefined : `…${marked(word, terms)}…`;
  }

  const from = Math.max(0, best.at - CONTEXT_CHARS);
  const to = Math.min(end, best.at + EXCERPT_CHARS);
  // Whole words, and no halves of an emoji.
  const before = indexed.slice(from, best.at).replace(from > 0 ? /^\S*\s|^[\udc00-\udfff]/ : "", "");
  const after = indexed.slice(best.at, to).replace(to < end ? /\s\S*$|[\ud800-\udbff]$/ : "", "");
  return `${from > 0 ? "…" : ""}${marked(before + after, terms)}${to < end ? "…" : ""}`;
}
