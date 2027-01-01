import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { decodeName, quoteAt, quoteFinder, TextOnPage, type AnnotationAnchor, type Passage } from "@atelier/shared";

/** What somebody can comment on with a click. */
export const BLOCKS =
  "img, .atelier-mermaid, .md-math, p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, tr, summary, dt, dd, figcaption, [data-line]";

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

/** The text of a rendered document, and where on the page each part of it is. */
export class ArticleText extends TextOnPage {
  constructor(private readonly article: Element) {
    super();
    this.read(article);
  }

  private read(parent: Element, isCode = false): void {
    for (const node of parent.childNodes) {
      if (node instanceof Text && (isCode || node.data.trim())) this.add(node, node.data);
      else if (node instanceof Text) this.separate(" ");
      if (!(node instanceof Element) || node.matches(EXTRAS)) continue;
      const source = sourceOf(node);
      const isBlock = BLOCK.test(node.tagName);
      if (isBlock) this.separate("\n");
      if (source === undefined) this.read(node, isCode || node.tagName === "PRE");
      else this.add(node, source);
      if (isBlock) this.separate("\n");
      else if (CELL.test(node.tagName)) this.separate("\t");
    }
  }

  override rangeOf(passage: Passage): Range {
    const first = this.pieceAt(passage.from);
    const label =
      first?.node instanceof Element &&
      passage.to <= first.to &&
      labelIn(first.node, this.text.slice(passage.from, passage.to));
    if (!label) return super.rangeOf(passage);
    const range = document.createRange();
    range.selectNodeContents(label);
    return range;
  }

  /** What a click on an element is about: the block that it is in, or of a diagram only the part with the same words. */
  passageAt(target: Element): Passage | null {
    const block = target.closest(BLOCKS);
    if (!block || !this.article.contains(block)) return null;
    const label = block.matches(".atelier-mermaid") ? labelAt(target, block) : undefined;
    const passage = this.passageIn(block);
    const part = passage && label && quoteFinder(this.text.slice(passage.from, passage.to))({ quote: label });
    return part && part.isSame ? { from: passage.from + part.from, to: passage.from + part.to } : passage;
  }

  /** What a comment on a passage says about its place. */
  anchorAt({ from, to }: Passage): Pick<AnnotationAnchor, "quote" | "before" | "after" | "near" | "line"> {
    const node = this.pieceAt(from)?.node;
    const block = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-line]");
    const line = Number(block?.dataset.line);
    return { ...quoteAt(this.text, from, to), ...(line ? { line } : {}) };
  }

  /** Where on the screen a passage begins. If a closed part of the document hides it, that is where its summary is. */
  boxOf(passage: Passage): DOMRect {
    const { from, to } = passage;
    const node = this.pieceAt(from)?.node;
    if (!node) return this.article.getBoundingClientRect();
    const closed = closedAround(node instanceof Element ? node : node.parentElement!);
    if (closed) return (closed.querySelector(":scope > summary") ?? closed).getBoundingClientRect();
    if (node instanceof Element) return (labelIn(node, this.text.slice(from, to)) ?? node).getBoundingClientRect();
    // The first letters are enough, and a long passage has a box for each line.
    const start = this.rangeOf({ from, to: Math.min(to, from + 2) });
    return start.getClientRects()[0] ?? node.parentElement!.getBoundingClientRect();
  }
}

/** How close to the edge of the screen something can be read, below the bar that may be there. */
const EDGE = 64;

/** Whether somebody sees this part of what a scroller shows. */
export function isInView(scroller: Element, at: Pick<DOMRect, "top" | "bottom">): boolean {
  const { top, bottom } = scroller.getBoundingClientRect();
  return at.top >= top + EDGE && at.bottom <= bottom - EDGE;
}

/** Brings a passage on screen, and to light what hides it. Nothing moves when it is there already. */
export function revealPassage(scroller: HTMLElement, text: ArticleText, passage: Passage, behavior: ScrollBehavior): void {
  const { startContainer } = text.rangeOf(passage);
  const around: HTMLElement[] = [];
  for (let el = startContainer.parentElement; el && el !== scroller; el = el.parentElement) around.push(el);
  for (const el of around) if (el instanceof HTMLDetailsElement) el.open = true;
  for (const el of around) {
    // A wide table or a long line of code.
    const [box, at] = [el.getBoundingClientRect(), text.boxOf(passage)];
    const isAside = el.scrollWidth > el.clientWidth && (at.left < box.left || at.left > box.right - 40);
    if (isAside && getComputedStyle(el).overflowX !== "visible") el.scrollLeft += at.left - box.left - 24;
  }
  const at = text.boxOf(passage);
  if (isInView(scroller, at)) return;
  const line = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.4;
  scroller.scrollTo({ top: scroller.scrollTop + at.top - line, behavior });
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

export interface CurrentText {
  /** Changes along with the text. */
  version: number;
  read: () => ArticleText;
  /** Call this in the layout effect that puts another text on the page, so that all that belongs to it is there in the same frame. */
  refresh: () => void;
}

/** The text of a document that is on the page now. */
export function useArticleText(articleRef: RefObject<HTMLElement | null>): CurrentText {
  const [version, setVersion] = useState(0);
  const current = useRef<ArticleText | null>(null);
  const observer = useRef<MutationObserver | null>(null);
  const refresh = useCallback(() => {
    observer.current?.takeRecords();
    current.current = null;
    setVersion((n) => n + 1);
  }, []);
  // Diagrams and formulas are drawn later.
  useLayoutEffect(() => {
    observer.current = new MutationObserver(refresh);
    observer.current.observe(articleRef.current!, { childList: true, characterData: true, subtree: true });
    return () => observer.current!.disconnect();
  }, [articleRef, refresh]);
  return { version, read: useCallback(() => (current.current ??= new ArticleText(articleRef.current!)), [articleRef]), refresh };
}
