import { quoteFinder, type FoundQuote, type Passage, type Quote } from "./quotes.js";

/** Some of the words of a text, and what shows them: a text node, or an element that stands for them, such as a picture. */
interface Piece extends Passage {
  node: Text | Element;
}

/**
 * The text position of a range boundary in this piece's node, or undefined if it is in another node. In an element, the
 * offset counts child nodes, not characters.
 */
function placeIn({ node, from, to }: Piece, container: Node, offset: number): number | undefined {
  if (container !== node) return undefined;
  if (node instanceof Text) return from + offset;
  return offset ? to : from;
}

/** What is written in a part of a web page, in one piece, and where on the page each of its words is. */
export class TextOnPage {
  private readonly parts: string[] = [];
  private length = 0;
  private whole: string | undefined;
  private readonly pieces: Piece[] = [];
  private finder: ((quote: Quote) => FoundQuote | null) | undefined;
  /** Where the last word ends. */
  protected end = 0;

  get text(): string {
    return (this.whole ??= this.parts.join(""));
  }

  private append(words: string): void {
    this.parts.push(words);
    this.length += words.length;
    this.whole = undefined;
  }

  protected add(node: Text | Element, words: string): void {
    if (!words) return;
    const from = this.length;
    this.append(words);
    this.pieces.push({ node, from, to: this.length });
    const end = words.trimEnd().length;
    if (end) this.end = from + end;
  }

  protected separate(by: string): void {
    if (this.length && this.end === this.length) this.append(by);
  }

  find(quote: Quote): FoundQuote | null {
    this.finder ??= quoteFinder(this.text);
    return this.finder(quote);
  }

  /** Undefined if there is no text. */
  pieceAt(place: number): Piece | undefined {
    let [low, high] = [0, this.pieces.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.pieces[middle]!.from <= place) low = middle;
      else high = middle - 1;
    }
    return this.pieces[low];
  }

  rangeOf({ from, to }: Passage): Range {
    const range = document.createRange();
    const first = this.pieceAt(from);
    const last = this.pieceAt(Math.max(from, to - 1));
    if (!first || !last) return range;
    if (first.node instanceof Text) range.setStart(first.node, Math.min(from, first.to) - first.from);
    else range.setStartBefore(first.node);
    if (last.node instanceof Text) range.setEnd(last.node, Math.min(to, last.to) - last.from);
    else range.setEndAfter(last.node);
    return range;
  }

  /** The first piece for which this is true. It has to be true for all that follow, too. */
  private indexOf(isTrue: (piece: Piece) => boolean): number {
    let [low, high] = [0, this.pieces.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (isTrue(this.pieces[middle]!)) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  passageOf(range: Range): Passage | null {
    const isHere = ({ node }: Piece) => node.getRootNode() === range.commonAncestorContainer.getRootNode();
    const endOf = ({ node }: Piece) => (node instanceof Text ? node.length : 0);
    const first = this.pieces[this.indexOf((it) => isHere(it) && range.comparePoint(it.node, endOf(it)) >= 0)];
    const last = this.pieces[this.indexOf((it) => isHere(it) && range.comparePoint(it.node, 0) > 0) - 1];
    if (!first || !last || first.from > last.from) return null;
    return {
      from: placeIn(first, range.startContainer, range.startOffset) ?? first.from,
      to: placeIn(last, range.endContainer, range.endOffset) ?? last.to,
    };
  }

  passageIn(el: Element): Passage | null {
    const range = document.createRange();
    range.selectNode(el);
    return this.passageOf(range);
  }
}
