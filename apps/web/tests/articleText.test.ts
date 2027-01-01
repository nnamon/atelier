import { afterEach, expect, test } from "bun:test";
import { ArticleText } from "../src/lib/articleText.js";

const { Text, Element, document } = globalThis;
afterEach(() => void Object.assign(globalThis, { Text, Element, document }));

test("an article without text still returns a box, a range and an anchor for a comment", () => {
  const range = { collapsed: true };
  Object.assign(globalThis, { Text: class {}, Element: class {}, document: { createRange: () => range } });
  const box = { top: 10 };
  const text = new ArticleText({ childNodes: [], getBoundingClientRect: () => box } as never);
  const passage = { from: 0, to: 0 };
  expect(text.boxOf(passage)).toBe(box as never);
  expect(text.rangeOf(passage)).toBe(range as never);
  expect(text.anchorAt(passage)).toEqual({ quote: "", before: "", after: "", near: 0 });
});
