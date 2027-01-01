import { describe, expect, test } from "bun:test";
import {
  decodeText,
  diffInlineTokens,
  diffLines,
  mergeFiles,
  mergeText,
  normalizeText,
  replaceText,
  textSplices,
  type Splice,
} from "../src/index.js";

/** Repeatable random numbers, so a failure can be run again. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const apply = (text: string, splices: Splice[]) =>
  splices.reduceRight((out, { at, remove, insert }) => out.slice(0, at) + insert + out.slice(at + remove), text);

const longDocument = (lines: number) =>
  Array.from({ length: lines }, (_, i) => `Line ${i} has some words in it.`).join("\n") + "\n";

test("text files are read in the encodings that programs on Windows still use", () => {
  const latin = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
  const utf16 = (text: string) => new Uint8Array(Buffer.from(`\ufeff${text}`, "utf16le"));
  const cases: Array<[Uint8Array, string | null]> = [
    [new TextEncoder().encode("naïve “text” 😀"), "naïve “text” 😀"],
    [new TextEncoder().encode("\ufeffa,b\r\n"), "a,b\r\n"],
    [new Uint8Array(), ""],
    [utf16("Größe 😀"), "Größe 😀"],
    [utf16("Größe").map((_, i, all) => all[i ^ 1]!), "Größe"],
    [latin("Gr\xf6\xdfe; 5\x80; \x93quoted\x94; caf\xe9"), "Größe; 5€; “quoted”; café"],
    [latin('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><p>caf\xe9'), '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><p>café'],
    [latin('<meta charset="no-such-thing"><p>caf\xe9'), '<meta charset="no-such-thing"><p>café'],
    // The start of a PNG, of a JPEG without its zero bytes, and UTF-8 that was cut off.
    [latin("\x89PNG\r\n\x1a\n\0\0\0\rIHDR"), null],
    [latin("\xff\xd8\xff\xe0\x10JFIF\x01\x02"), null],
    [new TextEncoder().encode("naïve “text” 😀").subarray(0, -2), null],
  ];
  for (const [bytes, text] of cases) expect(decodeText(bytes)).toBe(text);
});

describe("small replacements", () => {
  test("two changes far apart in a long document leave everything between them alone", () => {
    for (const lines of [100, 501, 3000, 40_000]) {
      const before = longDocument(lines);
      const after = before.replace("Line 0 ", "Line zero ").replace(`Line ${lines - 1} `, "The last line ");
      const splices = textSplices(before, after);
      expect(apply(before, splices)).toBe(after);
      const touched = splices.reduce((sum, s) => sum + s.remove, 0);
      expect(touched).toBeLessThan(20);
      expect(diffLines(before, after).filter((l) => l.type !== "context")).toHaveLength(4);
    }
  });

  test("one changed word leaves the rest of its paragraph alone", () => {
    const before = "The quick brown fox jumps over the lazy dog, then it sleeps.";
    expect(textSplices(before, before.replace("quick", "slow").replace("sleeps", "rests"))).toEqual([
      { at: 4, remove: 5, insert: "slow" },
      { at: before.indexOf("sleeps"), remove: 5, insert: "rest" },
    ]);
  });

  test("an unrelated passage is replaced as a whole", () => {
    expect(textSplices("one of the first things to say here\n", "a completely different sentence of its own\n")).toHaveLength(1);
  });

  test("an emoji is never cut in half", () => {
    // These two share the first half of their character code.
    for (const [from, to] of [["😀", "😁"], ["a😀b", "a😁b"], ["x\n😀\ny", "x\n😁\ny"], ["👩‍💻 ok", "👩‍🔬 ok"]] as const) {
      const splices = textSplices(from, to);
      expect(apply(from, splices)).toBe(to);
      // Encoding fails on half a character.
      for (const { insert } of splices) encodeURIComponent(insert);
      for (const { at } of splices) encodeURIComponent(from.slice(0, at));
    }
  });

  test("random edits always give exactly the wanted text", () => {
    const random = randomFrom(7);
    const pieces = ["word ", "the ", "\n", "\n\n", "- item\n", "  ", "😀", "😁", "é", "```\n", "a", "# Heading\n", "}\n", "}\n"];
    const text = (size: number) => Array.from({ length: size }, () => pieces[random(pieces.length)]).join("");
    for (let round = 0; round < 600; round++) {
      const from = text(random(120));
      let to = from;
      for (let n = random(5); n > 0; n--) {
        const units = [...to];
        units.splice(random(units.length + 1), random(20), text(random(8)));
        to = units.join("");
      }
      let edited = from;
      replaceText(
        {
          toString: () => edited,
          insert: (at, added) => void (edited = apply(edited, [{ at, remove: 0, insert: added }])),
          delete: (at, length) => void (edited = apply(edited, [{ at, remove: length, insert: "" }])),
        },
        to
      );
      expect(edited).toBe(to);
      expect(diffLines(from, to).filter((l) => l.type !== "add").map((l) => l.content)).toEqual(diffLines(from, "").map((l) => l.content));
      expect(diffInlineTokens(from, to).filter((s) => s.type !== "add").map((s) => s.text).join("")).toBe(from);
      expect(diffInlineTokens(from, to).filter((s) => s.type !== "del").map((s) => s.text).join("")).toBe(to);
    }
  });

  test("a rewrite of a very large document stays fast", () => {
    const before = longDocument(60_000);
    const started = performance.now();
    const after = before.replaceAll("words", "text");
    expect(apply(before, textSplices(before, after))).toBe(after);
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe("merging two versions", () => {
  const base = "# Plan\n\nFirst point.\n\nSecond point.\n\nThird point.\n";

  test("changes in different places are both kept", () => {
    const mine = base.replace("First point.", "First point, with my note.");
    const theirs = base.replace("Third point.", "Third point, revised.").replace("# Plan", "# The plan");
    const merged = "# The plan\n\nFirst point, with my note.\n\nSecond point.\n\nThird point, revised.\n";
    expect(mergeText(base, mine, theirs)).toBe(merged);
    expect(mergeText(base, theirs, mine)).toBe(merged);
  });

  test("text the other side already has is not repeated", () => {
    const partly = base.replace("Second point.", "Second point. I was typing");
    const fully = base.replace("Second point.", "Second point. I was typing this sentence.");
    expect(mergeText(base, fully, partly)).toBe(fully);
    expect(mergeText(base, partly, fully)).toBe(fully);
    expect(mergeText(base, fully, fully)).toBe(fully);
  });

  test("a deletion on the other side is kept", () => {
    const mine = base.replace("First point.", "First point!");
    expect(mergeText(base, mine, base.replace("\n\nThird point.", ""))).toBe("# Plan\n\nFirst point!\n\nSecond point.\n");
    expect(mergeText(base, base, "")).toBe("");
  });

  test("two different additions at one place are both kept, and my rewrite wins over theirs", () => {
    expect(mergeText("a\n", "a\nmine\n", "a\ntheirs\n")).toBe("a\ntheirs\nmine\n");
    expect(mergeText("The old text.", "The mine text.", "The other text.")).toBe("The mine text.");
  });

  test("one side unchanged gives the other side", () => {
    const random = randomFrom(3);
    for (let round = 0; round < 200; round++) {
      const lines = Array.from({ length: 30 }, () => `line ${random(9)}`);
      const changed = [...lines];
      changed.splice(random(30), random(6), ...Array.from({ length: random(4) }, () => `new ${random(9)}`));
      const [a, b] = [lines.join("\n"), changed.join("\n")];
      expect(mergeText(a, a, b)).toBe(b);
      expect(mergeText(a, b, a)).toBe(b);
      expect(mergeText(a, b, b)).toBe(b);
    }
  });

  test("files added, changed or deleted on one side", () => {
    const files = { "index.md": "one\n", "kept.css": "x", "gone.css": "y", "both.js": "z" };
    expect(
      mergeFiles(
        files,
        { "index.md": "one\ntwo\n", "kept.css": "x", "gone.css": "y", "mine.ts": "m" },
        { "index.md": "zero\none\n", "kept.css": "x2", "both.js": "z", "theirs.ts": "t" }
      )
    ).toEqual({ "index.md": "zero\none\ntwo\n", "kept.css": "x2", "mine.ts": "m", "theirs.ts": "t" });
    // Deleting a file the other side is still working on does not throw that work away.
    expect(mergeFiles({ a: "1", b: "1" }, { a: "1" }, { a: "1", b: "2" })).toEqual({ a: "1", b: "2" });
  });

  test("files named like properties that every object inherits", () => {
    const [one, two] = [{ constructor: "one\n" }, { constructor: "one\ntwo\n", toString: "text\n" }];
    const merged = (...files: Parameters<typeof mergeFiles>) => Object.entries(mergeFiles(...files));
    expect(merged({}, {}, two)).toEqual(Object.entries(two));
    expect(merged({}, two, {})).toEqual(Object.entries(two));
    expect(merged(one, two, { constructor: "zero\none\n" })).toEqual([["constructor", "zero\none\ntwo\n"], ["toString", "text\n"]]);
    expect(merged(two, {}, two)).toEqual([]);
  });
});

test("line ends and byte order marks are normalised", () => {
  expect(normalizeText("\uFEFFone\r\ntwo\rthree\n")).toBe("one\ntwo\nthree\n");
  expect(normalizeText("one\n\n two")).toBe("one\n\n two");
});
