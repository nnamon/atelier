import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TextOnPage } from "../src/textOnPage.js";

// A minimal fake of the DOM that `TextOnPage` uses: a body whose children have no children.
class FakeElement {
  getRootNode = () => body;
}
class FakeText extends FakeElement {
  constructor(readonly data: string) {
    super();
  }
  get length() {
    return this.data.length;
  }
}
type FakeNode = FakeElement | FakeText;
type Boundary = [container: FakeNode, offset: number];
const body = new FakeElement();

class FakeRange {
  commonAncestorContainer = body;
  constructor(private nodes: FakeNode[], public start: Boundary = [body, 0], public end: Boundary = [body, 0]) {}

  get startContainer() {
    return this.start[0];
  }
  get startOffset() {
    return this.start[1];
  }
  get endContainer() {
    return this.end[0];
  }
  get endOffset() {
    return this.end[1];
  }
  setStart = (...start: Boundary) => void (this.start = start);
  setEnd = (...end: Boundary) => void (this.end = end);
  setStartBefore = (node: FakeNode) => this.setStart(body, this.nodes.indexOf(node));
  setEndAfter = (node: FakeNode) => this.setEnd(body, this.nodes.indexOf(node) + 1);

  /** A boundary as a number, for comparisons. */
  private placeOf([container, offset]: Boundary) {
    return container === body ? offset * 1000 : this.nodes.indexOf(container) * 1000 + 1 + offset;
  }
  comparePoint(...point: Boundary) {
    const at = this.placeOf(point);
    return at < this.placeOf(this.start) ? -1 : at > this.placeOf(this.end) ? 1 : 0;
  }
}

const [before, image, after] = [new FakeText("See "), new FakeElement(), new FakeText(" here")];
const nodes = [before, image, after];

class Page extends TextOnPage {
  constructor(pieces: Array<[FakeNode, string]>) {
    super();
    for (const [node, words] of pieces) this.add(node as never, words);
  }
}

describe("TextOnPage", () => {
  const { Text, Element, document } = globalThis;
  beforeAll(() => void Object.assign(globalThis, { Text: FakeText, Element: FakeElement, document: { createRange: () => new FakeRange(nodes) } }));
  afterAll(() => void Object.assign(globalThis, { Text, Element, document }));

  // `<body>See <img alt="a chart"> here</body>`
  const page = () => new Page([[before, before.data], [image, "a chart"], [after, after.data]]);

  test("reads selection offsets as characters in a text node and as child nodes in an element", () => {
    const selected = (start: Boundary, end: Boundary) => {
      const passage = page().passageOf(new FakeRange(nodes, start, end) as never);
      return passage && page().text.slice(passage.from, passage.to);
    };
    expect(selected([before, 1], [after, 3])).toBe("ee a chart he");
    expect(selected([before, 0], [image, 1])).toBe("See a chart");
    expect(selected([before, 0], [image, 0])).toBe("See ");
    expect(selected([image, 0], [image, 1])).toBe("a chart");
    expect(selected([image, 0], [after, 5])).toBe("a chart here");
    expect(selected([image, 1], [after, 5])).toBe(" here");
    expect(selected([body, 1], [body, 2])).toBe("a chart");
  });

  test("returns the range of a passage, including whole elements", () => {
    const rangeOf = (from: number, to: number) => {
      const { start, end } = page().rangeOf({ from, to }) as never as FakeRange;
      return [start, end];
    };
    expect(rangeOf(1, 3)).toEqual([[before, 1], [before, 3]]);
    expect(rangeOf(1, 6)).toEqual([[before, 1], [body, 2]]);
    expect(rangeOf(5, 13)).toEqual([[body, 1], [after, 2]]);
  });

  test("returns an empty range and no passage if there is no text", () => {
    const empty = new Page([]);
    expect(empty.pieceAt(0)).toBeUndefined();
    expect(empty.rangeOf({ from: 0, to: 3 })).toMatchObject({ start: [body, 0], end: [body, 0] });
    expect(empty.passageOf(new FakeRange(nodes, [before, 0], [after, 5]) as never)).toBeNull();
  });
});
