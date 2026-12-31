import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { decodeName, quoteAt, quoteFinder, type AnnotationAnchor, type FoundQuote, type Quote } from "@atelier/shared";

/** A text node, or an element that is written differently in the source, such as a formula. */
interface Piece {
  node: Text | Element;
  start: number;
  end: number;
}

export interface Passage {
  from: number;
  to: number;
}

/** Shown with the text, but not a part of it. */
const EXTRAS = ".md-code-bar, .md-anchor, .obs-widget-bar, .sr-only, style, script";
const BLOCK = /^(?:p|li|h[1-6]|blockquote|pre|div|section|[uod]l|d[td]|table|tr|details|summary|figure|figcaption|hr|br)$/i;
const CELL = /^t[dh]$/i;

function nameOfPicture({ alt, src }: HTMLImageElement): string {
  return alt || (/^https?:/.test(src) ? decodeName(new URL(src).pathname.split("/").pop()!) : "");
}

/** What a formula, a picture or a diagram is in the source of the document. */
function sourceOf(el: Element): string | undefined {
  if (el instanceof HTMLImageElement) return nameOfPicture(el);
  const { tex, mermaid } = (el as HTMLElement).dataset;
  return tex ?? (mermaid && decodeURIComponent(mermaid));
}

/** The text of a rendered document in one piece, and where on the page each part of it is. */
export class ArticleText {
  readonly text: string;
  readonly find: (quote: Quote) => FoundQuote | null;
  private readonly pieces: Piece[] = [];

  constructor(article: Element) {
    let text = "";
    const add = (node: Text | Element, words: string) => {
      if (words) this.pieces.push({ node, start: text.length, end: text.length + words.length });
      text += words;
    };
    const separate = (by: string) => {
      if (text && !/\s$/.test(text)) text += by;
    };
    const read = (parent: Element, isCode = false) => {
      for (const node of parent.childNodes) {
        if (node instanceof Text && (isCode || node.data.trim())) add(node, node.data);
        else if (node instanceof Text) separate(" ");
        if (!(node instanceof Element) || node.matches(EXTRAS)) continue;
        const source = sourceOf(node);
        const isBlock = BLOCK.test(node.tagName);
        if (isBlock) separate("\n");
        if (source === undefined) read(node, isCode || node.tagName === "PRE");
        else add(node, source);
        if (isBlock) separate("\n");
        else if (CELL.test(node.tagName)) separate("\t");
      }
    };
    read(article);
    this.text = text;
    this.find = quoteFinder(text);
  }

  private pieceAt(place: number): Piece {
    let [low, high] = [0, this.pieces.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.pieces[middle]!.start <= place) low = middle;
      else high = middle - 1;
    }
    return this.pieces[low]!;
  }

  rangeOf({ from, to }: Passage): Range {
    const range = document.createRange();
    const first = this.pieceAt(from);
    const last = this.pieceAt(Math.max(from, to - 1));
    const label = first === last && first.node instanceof Element && labelIn(first.node, this.text.slice(from, to));
    if (label) {
      range.selectNodeContents(label);
      return range;
    }
    if (first.node instanceof Text) range.setStart(first.node, Math.min(from, first.end) - first.start);
    else range.setStartBefore(first.node);
    if (last.node instanceof Text) range.setEnd(last.node, Math.min(to, last.end) - last.start);
    else range.setEndAfter(last.node);
    return range;
  }

  passageOf(range: Range): Passage | null {
    const inside = this.pieces.filter(({ node }) => range.intersectsNode(node));
    const [first, last] = [inside[0], inside.at(-1)];
    if (!first || !last) return null;
    return {
      from: first.start + (range.startContainer === first.node ? range.startOffset : 0),
      to: range.endContainer === last.node ? last.start + range.endOffset : last.end,
    };
  }

  /** The passage that an element stands for, or of a diagram only the part with these words. */
  passageIn(element: Element, label?: string): Passage | null {
    const range = document.createRange();
    range.selectNode(element);
    const passage = this.passageOf(range);
    const part = passage && label && quoteFinder(this.text.slice(passage.from, passage.to))({ quote: label });
    return part && part.isSame ? { from: passage.from + part.from, to: passage.from + part.to } : passage;
  }

  /** What a comment on a passage says about its place. */
  anchorAt({ from, to }: Passage): Pick<AnnotationAnchor, "quote" | "before" | "after" | "near" | "line"> {
    const { node } = this.pieceAt(from);
    const block = (node instanceof Element ? node : node.parentElement!).closest<HTMLElement>("[data-line]");
    const line = Number(block?.dataset.line);
    return { ...quoteAt(this.text, from, to), ...(line ? { line } : {}) };
  }

  /** Where on the screen a passage begins. If a closed part of the document hides it, that is where its summary is. */
  boxOf(passage: Passage): DOMRect {
    const { from, to } = passage;
    const { node } = this.pieceAt(from);
    const closed = closedAround(node instanceof Element ? node : node.parentElement!);
    if (closed) return (closed.querySelector(":scope > summary") ?? closed).getBoundingClientRect();
    if (node instanceof Element) return (labelIn(node, this.text.slice(from, to)) ?? node).getBoundingClientRect();
    // The first letters are enough, and a long passage has a box for each line.
    const start = this.rangeOf({ from, to: Math.min(to, from + 2) });
    return start.getClientRects()[0] ?? node.parentElement!.getBoundingClientRect();
  }
}

/** The outermost closed `<details>` that hides an element. */
function closedAround(el: Element): HTMLDetailsElement | undefined {
  const around: HTMLDetailsElement[] = [];
  for (let it = el.parentElement?.closest("details"); it; it = it.parentElement?.closest("details")) around.unshift(it);
  return around.find((it) => !it.open && !it.querySelector(":scope > summary")?.contains(el));
}

const lettersOf = (text: string) => text.replace(/<[^>]*>|[^\p{L}\p{N}]+/gu, "");

/** The part of a diagram that these words are written on. */
export function labelIn(diagram: Element, words: string): Element | undefined {
  const wanted = lettersOf(words);
  return [...diagram.querySelectorAll("text, foreignObject")].find((it) => lettersOf(it.textContent!) === wanted);
}

/** What is written on the part of a diagram that somebody clicked. */
export function labelAt(target: Element, diagram: Element): string | undefined {
  // Each word of a label can be an element of its own.
  const start = target.closest("text, foreignObject") ?? target;
  for (let el: Element | null = start; el && el !== diagram && el.tagName !== "svg"; el = el.parentElement) {
    const words = el.textContent!.trim().replace(/\s+/g, " ");
    if (words) return words.length <= 120 ? words : undefined;
  }
}

/** The text of a document that is on the page now. `version` changes along with it. */
export function useArticleText(articleRef: RefObject<HTMLElement | null>): { version: number; read: () => ArticleText } {
  const [version, setVersion] = useState(0);
  const current = useRef<ArticleText | null>(null);
  useLayoutEffect(() => {
    const observer = new MutationObserver(() => {
      current.current = null;
      setVersion((n) => n + 1);
    });
    observer.observe(articleRef.current!, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [articleRef]);
  return { version, read: useCallback(() => (current.current ??= new ArticleText(articleRef.current!)), [articleRef]) };
}
