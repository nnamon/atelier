import { quoteAt, quoteFinder, quoteOf, type FoundQuote, type Quote } from "./quotes.js";
import type { AnnotationAnchor, AnnotationThread, ArtifactKind } from "./schemas.js";
import { slidesOf } from "./slides.js";
import { shorten } from "./text.js";

export interface Commented {
  kind: ArtifactKind;
  entryFile: string;
  files: Record<string, string>;
}

/** Longer ones are mostly data, and reading them takes a while. */
const MAX_PAGE_CHARS = 1_000_000;
/** What a line of Markdown starts with before its words. */
const LINE_MARKS = /^[\s>]*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?)?/i;

/** The words of a line, without the marks of a heading or a list. */
export function wordsOfLine(line: string): { from: number; to: number } | null {
  const from = LINE_MARKS.exec(line)![0].length;
  return /[\p{L}\p{N}]/u.test(line.slice(from)) ? { from, to: line.length } : null;
}

/** A file, as far as somebody needs it to tell where words are. */
class Source {
  private readonly starts: number[] = [0];
  private readonly finder: (quote: Quote) => FoundQuote | null;

  constructor(readonly text: string) {
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) this.starts.push(at + 1);
    this.finder = quoteFinder(text);
  }

  find = (quote: Quote) => this.finder(quote);

  get lines(): number {
    return this.starts.length;
  }

  lineOf(place: number): number {
    let [low, high] = [0, this.starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= place) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }

  /** Where a line begins and ends. */
  span(line: number): { from: number; to: number } {
    return { from: this.starts[line - 1]!, to: (this.starts[line] ?? this.text.length + 1) - 1 };
  }
}

class Sources {
  private readonly read = new Map<string, Source>();
  private slides: number[] | undefined;

  constructor(readonly artifact: Commented) {}

  get isDocument(): boolean {
    return this.artifact.kind === "markdown" || this.artifact.kind === "deck";
  }

  isDeck = (path: string) => this.artifact.kind === "deck" && path === this.artifact.entryFile;

  /** The file that a comment is on. Those on the main file don't always say so. */
  pathOf({ filePath }: AnnotationAnchor): string {
    return filePath ?? this.artifact.entryFile;
  }

  has = (path: string) => Object.hasOwn(this.artifact.files, path);

  /** Undefined if there is no such file, or if it's too long to look at. */
  at(path: string): Source | undefined {
    if (!this.has(path)) return;
    const text = this.artifact.files[path]!;
    if (!this.isDocument && text.length > MAX_PAGE_CHARS) return;
    if (!this.read.has(path)) this.read.set(path, new Source(text));
    return this.read.get(path);
  }

  /** The lines on which the slides of a deck begin. */
  get slideLines(): number[] {
    return (this.slides ??= slidesOf(this.artifact.files[this.artifact.entryFile] ?? "").map(({ line }) => line));
  }

  slideAt(line: number): number {
    return Math.max(0, this.slideLines.filter((start) => start <= line).length - 1);
  }
}

export const QUOTE_NOTES = {
  changed: "These words were changed since. The line is where they were.",
  gone: "These words are not in the text anymore.",
  unclear: "These words are in the text more than once. The line is the most likely one.",
};

/**
 * Before 0.9, a comment on a slide was always one on a place, with the words that were there. Those could begin with the
 * number of the slide, or be nothing else.
 */
function upgradeAnchor(anchor: AnnotationAnchor): AnnotationAnchor {
  const { type, quote, before, slideIndex } = anchor;
  if (type !== "point" || slideIndex === undefined || !quote || before !== undefined) return anchor;
  const words = quote.replace(/^slide \d+( \/ \d+)?\s*/i, "");
  return words ? { ...anchor, type: "element", quote: words } : { ...anchor, quote: undefined };
}

/** Tells for open comments where their words are now, for whoever only knows the source of an artifact. */
export function locateComments<T extends AnnotationThread>(
  threads: T[],
  artifact: Commented,
  which: "open" | "all" = "open"
): T[] {
  const sources = new Sources(artifact);
  return threads.map((it) => {
    const thread: T = { ...it, anchor: upgradeAnchor(it.anchor), quoteNote: undefined };
    const { anchor, status } = thread;
    if (!anchor.quote || (status !== "open" && which === "open")) return thread;
    const locate = (path: string) => {
      const source = sources.at(path);
      const found = source?.find(quoteOf(anchor));
      return found && { found, place: { filePath: path, line: source!.lineOf(found.from) } };
    };

    if (!sources.isDocument && anchor.filePath === undefined) {
      // What a page shows can come from any of its files, or from none of them. A few letters are in its code by chance.
      const places = Object.keys(artifact.files).flatMap((path) => locate(path) ?? []);
      const [at] = places;
      const { from, to, isSame, isClear } = at?.found ?? {};
      const text = at && artifact.files[at.place.filePath]!;
      const isWord = text && !/[\p{L}\p{N}_$-]/u.test(`${text[from! - 1] ?? ""}${text[to!] ?? ""}`);
      return places.length === 1 && isSame && isClear && isWord ? { ...thread, anchor: { ...anchor, ...at!.place } } : thread;
    }
    const path = sources.pathOf(anchor);
    if (sources.has(path) && !sources.at(path)) return thread;
    const at = locate(path);
    if (!at) return { ...thread, anchor: { ...anchor, filePath: path, line: undefined }, quoteNote: QUOTE_NOTES.gone };
    const { found, place } = at;
    const slide = sources.isDeck(path) ? { slideIndex: sources.slideAt(place.line) } : {};
    const note = !found.isSame ? QUOTE_NOTES.changed : !found.isClear ? QUOTE_NOTES.unclear : undefined;
    return { ...thread, anchor: { ...anchor, ...place, ...slide }, quoteNote: note };
  });
}

/**
 * Completes what a comment says about its place, so that it can be found again after the text around it was changed: somebody
 * may only name a line, a slide, or a few words. Says so if that isn't right for this text.
 */
export function completeAnchor(anchor: AnnotationAnchor, artifact: Commented): { anchor: AnnotationAnchor; problem?: string } {
  const sources = new Sources(artifact);
  const path = sources.pathOf(anchor);
  const source = sources.at(path);
  const problem = (text: string) => ({ anchor, problem: text });
  if (anchor.filePath !== undefined && !sources.has(path)) return problem(`There is no file "${path}".`);
  // People select in the finished text, and what stood around it was sent along.
  if (!source || anchor.before !== undefined || anchor.after !== undefined) return { anchor };
  if (anchor.line !== undefined && anchor.line > source.lines) return problem(`"${path}" has only ${source.lines} lines.`);

  const isDeck = sources.isDeck(path);
  if (isDeck && anchor.slideIndex !== undefined && anchor.slideIndex >= sources.slideLines.length) {
    return problem(`There are only ${sources.slideLines.length} slides. \`slideIndex\` starts at 0.`);
  }
  /** The line or the slide it names. */
  let part = anchor.line === undefined ? undefined : source.span(anchor.line);
  if (!part && isDeck && anchor.slideIndex !== undefined && anchor.xPct === undefined) {
    const [first, next = source.lines + 1] = sources.slideLines.slice(anchor.slideIndex);
    part = { from: source.span(first!).from, to: source.span(next - 1).to };
  }
  const keep = (from: number, to: number) => {
    const { quote, ...around } = quoteAt(source.text, from, to);
    const line = source.lineOf(from);
    return {
      anchor: {
        ...anchor,
        ...around,
        type: anchor.type === "general" ? ("text" as const) : anchor.type,
        quote: anchor.quote ?? quote,
        filePath: path,
        line,
        ...(isDeck ? { slideIndex: sources.slideAt(line) } : {}),
      },
    };
  };

  if (anchor.quote === undefined) {
    if (!part) return { anchor };
    if (anchor.line !== undefined && !source.text.slice(part.from, part.to).trim()) return problem(`Line ${anchor.line} of "${path}" is empty.`);
    const { from, to } = source.span(source.lineOf(part.from));
    const words = wordsOfLine(source.text.slice(from, to));
    return words ? keep(from + words.from, from + words.to) : { anchor };
  }

  // What a page shows can be made by its code.
  const isPage = artifact.kind === "html" || artifact.kind === "react" || artifact.kind === "3d";
  if (isPage && anchor.filePath === undefined) return { anchor };
  const near = part ? (part.from + part.to) / 2 / Math.max(1, source.text.length) : quoteOf(anchor).near;
  const found = source.find({ quote: anchor.quote, near });
  const quoted = `"${shorten(anchor.quote.replace(/\s+/g, " "), 80)}"`;
  if (!found?.isSame) return problem(`${quoted} is not in "${path}". Quote the text as it is there.`);
  if (!found.isClear && !part && anchor.near === undefined && anchor.yPct === undefined) {
    return problem(`${quoted} is in "${path}" more than once. Quote more of the text, or pass its \`line\` too.`);
  }
  return keep(found.from, found.to);
}

const SHORT_QUOTE = 60;
const AROUND = 40;

/** A short quote together with the words around it, because the same few words can be in a text more than once. */
export function quoteInContext({ quote, before = "", after = "" }: AnnotationAnchor): string | undefined {
  if (!quote || quote.length > SHORT_QUOTE) return;
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const [left, right] = [flat(before), flat(after)];
  if (!left.trim() && !right.trim()) return;
  const start = left.length > AROUND ? `… ${left.slice(-AROUND).replace(/^\S*\s/, "")}` : left;
  const end = right.length > AROUND ? `${right.slice(0, AROUND).replace(/\s\S*$/, "")} …` : right;
  return `${start}**${flat(quote)}**${end}`.trim();
}
