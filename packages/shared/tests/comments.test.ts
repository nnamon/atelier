import { describe, expect, test } from "bun:test";
import { completeAnchor, locateComments, quoteInContext, type Commented } from "../src/comments.js";
import { quoteAt } from "../src/quotes.js";
import type { AnnotationAnchor, AnnotationThread } from "../src/schemas.js";
import { slidesOf } from "../src/slides.js";

const thread = (anchor: Partial<AnnotationAnchor>, status: "open" | "resolved" = "open") =>
  ({ id: "a", status, anchor: { type: "text", ...anchor }, body: "Why?", replies: [] }) as unknown as AnnotationThread;

const locate = (artifact: Commented, anchor: Partial<AnnotationAnchor>, status?: "open" | "resolved") => {
  const [{ anchor: now, quoteNote } = thread({})] = locateComments([thread(anchor, status)], artifact);
  return { path: now.filePath, line: now.line, slide: now.slideIndex, note: quoteNote };
};

const doc = (text: string): Commented => ({ kind: "markdown", entryFile: "index.md", files: { "index.md": text } });
const deck = (text: string): Commented => ({ kind: "deck", entryFile: "slides.md", files: { "slides.md": text } });

describe("slides", () => {
  test("end at a line of dashes, but not inside of code or of the properties", () => {
    const text = [
      "---", "title: Plan", "---", "", "# One", "", "---", "", "````md", "```", "---", "```", "````", "Two", "---", "---", "", "   ", "---",
      "    indented", "```js```", " --- ", "~~~", "---",
    ].join("\n");
    expect(slidesOf(text)).toEqual([
      { text: "# One", line: 5 },
      { text: "````md\n```\n---\n```\n````\nTwo", line: 9 },
      { text: "    indented\n```js```", line: 20 },
      { text: "~~~\n---", line: 23 },
    ]);
    expect(slidesOf("One\r\n\r\n---\r\nTwo\r\n")).toEqual([{ text: "One", line: 1 }, { text: "Two", line: 4 }]);
    expect(slidesOf("\n---\n\n")).toEqual([]);
    expect(slidesOf("---\n\n# No properties\n---\nb: c")).toEqual([{ text: "# No properties", line: 3 }, { text: "b: c", line: 5 }]);
  });
});

describe("locateComments", () => {
  const text = "# Limits\n\nThe first timeout is short.\n\nThe second timeout is longer than the first, and **ends** the call.\n";
  const at = text.lastIndexOf("timeout");
  const second = quoteAt(text, at, at + 7);

  test("tells the line where the words are now", () => {
    expect(locate(doc(text), second)).toEqual({ path: "index.md", line: 5, slide: undefined, note: undefined });
    const longer = text.replace("# Limits\n", "# Limits\n\nA timeout ends a call.\n\nHere is one more timeout.\n");
    expect(locate(doc(longer), { ...second, line: 5 })).toMatchObject({ line: 9, note: undefined });
    // From the finished document, over the marks of its source.
    expect(locate(doc(text), { quote: "first, and ends the call" })).toMatchObject({ line: 5, note: undefined });
  });

  test("says what became of the words", () => {
    expect(locate(doc(text.replace("second timeout", "second limit")), { ...second, line: 5 })).toMatchObject({
      line: 5, note: expect.stringContaining("edited"),
    });
    expect(locate(doc("# Something else\n"), { ...second, line: 5 })).toEqual({
      path: "index.md", line: undefined, slide: undefined, note: expect.stringContaining("no longer in the document"),
    });
    // A comment from before 0.9, which only knows how far down the page it was.
    expect(locate(doc(text), { quote: "timeout", yPct: 90 })).toMatchObject({ line: 5, note: expect.stringContaining("multiple times") });
    expect(locate(doc(text), { quote: "gone", line: 4 }, "resolved")).toMatchObject({ line: 4, note: undefined });
    expect(locate(doc(text), { line: 4 })).toMatchObject({ line: 4, note: undefined });
  });

  test("looks into the file a comment is on", () => {
    const files = { "index.md": "One\n", "notes/a.md": "Zero\n\nOne\n" };
    const artifact: Commented = { kind: "markdown", entryFile: "index.md", files };
    expect(locate(artifact, { quote: "One", filePath: "notes/a.md" })).toMatchObject({ path: "notes/a.md", line: 3 });
    expect(locate(artifact, { quote: "One" })).toMatchObject({ path: "index.md", line: 1 });
    expect(locate(artifact, { quote: "One", filePath: "gone.md", line: 7 })).toMatchObject({
      path: "gone.md", line: undefined, note: expect.stringContaining("no longer in the document"),
    });
  });

  test("follows a slide that has moved", () => {
    const quote = { quote: "Two", slideIndex: 1 };
    expect(locate(deck("# One\n\n---\n\n# Two\n"), quote)).toMatchObject({ slide: 1, line: 5 });
    expect(locate(deck("---\ntitle: x\n---\n# New\n\n---\n# One\n---\n\n# Two\n"), quote)).toMatchObject({ slide: 2, line: 10 });
  });

  test("follows a slide by its title if somebody pointed at an empty spot of it", () => {
    const slides = "# One\n\n---\n\n# Chart\n\n![](a.svg)\n";
    const at = { type: "point" as const, xPct: 50, yPct: 90, slideIndex: 1, quote: "Chart", before: "", after: "\n", near: 0.5 };
    expect(locate(deck(slides), at)).toMatchObject({ slide: 1, note: undefined });
    expect(locate(deck(`# New\n\n---\n\n${slides}`), at)).toMatchObject({ slide: 2, note: undefined });
  });

  test("reads comments on slides from before 0.9", () => {
    const slides = deck("# One\n\n---\n\n# Two\n\nThe total is wrong\n");
    const upgraded = (quote: string, status?: "resolved") => {
      const old = thread({ type: "point", slideIndex: 0, xPct: 10, yPct: 20, quote }, status);
      const { type, quote: words, slideIndex } = locateComments([old], slides, "all")[0]!.anchor;
      return { type, words, slideIndex };
    };
    expect(upgraded("Slide 2 / 2 The total is wrong")).toEqual({ type: "element", words: "The total is wrong", slideIndex: 1 });
    expect(upgraded("The total is wrong", "resolved")).toEqual({ type: "element", words: "The total is wrong", slideIndex: 1 });
    expect(upgraded("SLIDE 01 / 02")).toEqual({ type: "point", words: undefined, slideIndex: 0 });
    expect(upgraded("Slide 1")).toEqual({ type: "point", words: undefined, slideIndex: 0 });
  });

  test("names the source of what a page shows, if there is only one", () => {
    const files = {
      "App.tsx": 'import { Row } from "./Row";\n\nexport default () => (\n  <main>\n    <h1>Open orders</h1>\n    <Row />\n  </main>\n);\n',
      "Row.tsx": "export const Row = () => <p>Nothing yet<b>!</b></p>;\n",
    };
    const app: Commented = { kind: "react", entryFile: "App.tsx", files };
    expect(locate(app, { quote: "Open orders", selector: "h1" })).toMatchObject({ path: "App.tsx", line: 5, note: undefined });
    expect(locate(app, { quote: "Nothing yet!", selector: "p" })).toMatchObject({ path: "Row.tsx", line: 1 });
    for (const quote of ["row", "42 orders"]) {
      expect(locate(app, { quote, selector: "p" })).toEqual({ path: undefined, line: undefined, slide: undefined, note: undefined });
    }
    const page: Commented = { kind: "html", entryFile: "index.html", files: { "index.html": `<p>Hi</p><!-- ${"x".repeat(1_000_000)} -->` } };
    expect(locate(page, { quote: "Hi" })).toMatchObject({ path: undefined, note: undefined });
    expect(locate(page, { quote: "Hi", filePath: "index.html", line: 1 })).toMatchObject({ line: 1, note: undefined });
  });
});

describe("completeAnchor", () => {
  const text = "# Limits\n\n- The timeout is short.\n- Another timeout is long.\n\n| a | b |\n";
  const complete = (anchor: Partial<AnnotationAnchor>, artifact = doc(text)) => completeAnchor({ type: "text", ...anchor }, artifact);

  test("takes the words of a line, so that a comment stays with them", () => {
    const { anchor, problem } = complete({ line: 4 });
    expect(problem).toBeUndefined();
    expect(anchor).toMatchObject({ quote: "Another timeout is long.", line: 4, filePath: "index.md" });
    expect(anchor.before).toEndWith("The timeout is short.\n");
    expect(locate(doc(`Before.\n\n${text}`), anchor)).toMatchObject({ line: 6, note: undefined });
    expect(complete({ line: 1 }).anchor.quote).toBe("Limits");
    expect(complete({ line: 2 }).anchor).toEqual({ type: "text", line: 2 });
  });

  test("knows which of several places is meant by the line, and corrects a line that is off", () => {
    const { anchor } = complete({ quote: "timeout", line: 4 });
    expect(anchor).toMatchObject({ quote: "timeout", line: 4 });
    expect(anchor.before).toEndWith("Another ");
    expect(complete({ quote: "timeout", line: 3 }).anchor.line).toBe(3);
    expect(complete({ quote: "is short", line: 6 }).anchor.line).toBe(3);
  });

  test("says what isn't right", () => {
    expect(complete({ quote: "time limit" }).problem).toContain('"time limit" is not in "index.md"');
    expect(complete({ quote: "timeout" }).problem).toContain("more than once");
    expect(complete({ line: 70 }).problem).toContain("has only 7 lines");
    expect(complete({ line: 2 }).problem).toBe('Line 2 of "index.md" is empty.');
    expect(complete({ quote: "a", filePath: "b.md" }).problem).toContain('no file "b.md"');
    expect(complete({ quote: "toString", filePath: "toString" }).problem).toContain("no file");
    expect(complete({ slideIndex: 2 }, deck("One\n\n---\nTwo")).problem).toContain("only 2 slides");
    expect(complete({ type: "general" })).toEqual({ anchor: { type: "general" } });
  });

  test("leaves alone what somebody selected in the finished text", () => {
    const anchor: AnnotationAnchor = { type: "text", quote: "gone by now", before: "", after: "x", near: 0.2 };
    expect(completeAnchor(anchor, doc(text))).toEqual({ anchor });
  });

  test("takes the title of a slide, and looks for words on the slide", () => {
    const slides = deck("# One\n\nThe end\n\n---\n\n# Two\n\nMore\n\nThe end\n\n---\n\nThe end\n");
    expect(complete({ slideIndex: 1 }, slides).anchor).toMatchObject({ quote: "Two", line: 7, slideIndex: 1 });
    expect([0, 1, 2].map((slideIndex) => complete({ slideIndex, quote: "The end" }, slides).anchor.line)).toEqual([3, 11, 15]);
    expect(complete({ quote: "More" }, slides).anchor).toMatchObject({ slideIndex: 1 });
    // Somebody clicked there.
    expect(complete({ slideIndex: 1, xPct: 5, yPct: 5 }, slides).anchor).toEqual({ type: "text", slideIndex: 1, xPct: 5, yPct: 5 });
  });

  test("doesn't expect the text of a page in its source", () => {
    const page: Commented = { kind: "html", entryFile: "index.html", files: { "index.html": "<p id=a></p>\n<p>Two\n" } };
    expect(complete({ quote: "42 orders" }, page)).toEqual({ anchor: { type: "text", quote: "42 orders" } });
    expect(complete({ quote: "42 orders", filePath: "index.html" }, page).problem).toContain("is not in");
    expect(complete({ filePath: "index.html", line: 2 }, page).anchor).toMatchObject({ quote: "<p>Two", line: 2 });
  });
});

test("a short quote comes with the words around it", () => {
  const text = "A sentence that is quite long and ends here. The second timeout\nis longer than all of the others that came before it.";
  const at = text.indexOf("timeout");
  expect(quoteInContext({ type: "text", ...quoteAt(text, at, at + 7) })).toBe(
    "… quite long and ends here. The second **timeout** is longer than all of the others that …"
  );
  expect(quoteInContext({ type: "text", ...quoteAt("Just that", 5, 9) })).toBe("Just **that**");
  expect(quoteInContext({ type: "text", ...quoteAt("All of it", 0, 9) })).toBeUndefined();
  expect(quoteInContext({ type: "text", quote: "Without anything around it" })).toBeUndefined();
  expect(quoteInContext({ type: "text", ...quoteAt(text, 0, 90) })).toBeUndefined();
});
