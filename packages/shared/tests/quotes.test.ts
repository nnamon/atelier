import { describe, expect, test } from "bun:test";
import { quoteAt, quoteFinder, type Quote } from "../src/quotes.js";

const findQuote = (text: string, quote: Quote) => quoteFinder(text)(quote);

/** Remembers the part between the bars of a text, and says what is found in another text. */
function follow(marked: string, now = marked.replaceAll("|", "")) {
  const [before, quote, after] = marked.split("|") as [string, string, string];
  const text = before + quote + after;
  const found = findQuote(now, quoteAt(text, before.length, before.length + quote.length));
  return found && { text: now.slice(found.from, found.to), at: found.from, isSame: found.isSame };
}

describe("quoteFinder", () => {
  test("finds the words that were meant, though they are in the text several times", () => {
    const text = "A timeout ends it. The second timeout is longer. No timeout at all.";
    for (const at of [...text.matchAll(/timeout/g)].map((it) => it.index)) {
      expect(findQuote(text, quoteAt(text, at, at + 7))).toEqual({ from: at, to: at + 7, isSame: true, isClear: true });
    }
    expect(findQuote(text, { quote: "timeout" })?.isClear).toBe(false);
    expect(findQuote(text, { quote: "second timeout" })?.isClear).toBe(true);
  });

  test("goes by the place when the surroundings are the same too", () => {
    const text = "| Yes | No |\n".repeat(200);
    const at = 13 * 120 + 8;
    expect(findQuote(text, quoteAt(text, at, at + 2))).toEqual({ from: at, to: at + 2, isSame: true, isClear: false });
    // A comment from before the surroundings were kept.
    expect(findQuote(text, { quote: "No", near: 0.5 })?.from).toBe(13 * 99 + 8);
  });

  test("finds in the source what somebody selected in the finished document", () => {
    const sources = {
      "run **`migrate` first**, then [see the guide](https://example.com/run/first) and go": "run migrate first, then see the guide and go",
      "1. One\n2. Two\n   - [x] three": "One\nTwo\nthree",
      "| Name | Value |\n| --- | --- |\n| a_b | *c* |": "NAME\tVALUE\na_b\tc",
      "Water is H<sub>2</sub>O&nbsp;and [[other-page|more]]": "Water is H2O and more",
      "> [!NOTE]\n> First line\n> goes on": "First line goes on",
      "Text ![a chart](chart.png) goes on": "Text a chart goes on",
      "```ts\nconst a = 1;\n```\n\nAfter": "const a = 1;\nAfter",
    };
    for (const [source, words] of Object.entries(sources)) {
      const found = findQuote(source, { quote: words })!;
      expect([words, found?.isSame]).toEqual([words, true]);
      const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
      expect(letters(source.slice(found.from, found.to)).startsWith(letters(words).slice(0, 3))).toBe(true);
      expect(letters(source.slice(found.from, found.to)).endsWith(letters(words).slice(-3))).toBe(true);
    }
  });

  test("finds in the finished document what somebody took from the source", () => {
    const source = "First see [the *old* guide](https://example.com/a/b?c=d), then [the *new* guide](https://example.com/x) again.";
    const text = "First see the old guide, then the new guide again.";
    const at = source.indexOf("[the *new*");
    const quote = quoteAt(source, at, source.indexOf(" again"));
    expect(quote.before).toBe("First see [the *old* guide, then ");
    expect(findQuote(text, quote)).toEqual({ from: text.indexOf("the new"), to: text.indexOf(" again"), isSame: true, isClear: true });
    const word = source.lastIndexOf("guide");
    expect(findQuote(text, quoteAt(source, word, word + 5))?.from).toBe(text.lastIndexOf("guide"));
  });

  test("knows where a long passage ends, though only its beginning is kept", () => {
    const passage = Array.from({ length: 90 }, (_, i) => `sentence number ${i} of it.`).join(" ");
    const text = `Something before. ${passage} What comes after it has more than a few letters.`;
    const quote = quoteAt(text, 18, 18 + passage.length);
    expect(quote.quote).toHaveLength(500);
    expect(findQuote(text, quote)).toMatchObject({ from: 18, to: 17 + passage.length, isSame: true });
    // To the end of the text.
    expect(findQuote(`New. Something before. ${passage}`, quoteAt(text.slice(0, 18 + passage.length), 18, 1e9))).toMatchObject({
      from: 23, to: 22 + passage.length,
    });
    expect(findQuote(`Something before. ${passage} An end.`, quote)).toMatchObject({ from: 18, to: 17 + passage.length });
    // In comments from before 0.9 only its beginning is known.
    expect(findQuote(`Something before. ${passage} An end.`, { ...quote, length: undefined })?.to).toBe(18 + 499);
  });

  test("knows which part of a repetitive text a long passage ends with", () => {
    const row = (i: number) => `| [Row ${i}](https://example.com/rows/${i}) | 1 | and what every row ends with, whatever its number |\n`;
    const [from, to] = [5, 55].map((i) => Array.from({ length: i }, (_, k) => row(k)).join("").length) as [number, number];
    const table = Array.from({ length: 80 }, (_, i) => row(i)).join("");
    const quote = quoteAt(table, from, to);
    const [start, end] = [table.indexOf("Row 5]"), table.lastIndexOf(" |", to)];
    expect(findQuote(table, quote)).toMatchObject({ from: start, to: end });
    expect(findQuote(`${"Something new. ".repeat(50)}${table}`, quote)).toMatchObject({ from: start + 750, to: end + 750 });
    // As it looks in the finished document.
    const shown = table.replace(/\]\([^)]*\)|\[/g, "");
    const found = findQuote(shown, quote)!;
    expect(shown.slice(found.from, found.to)).toMatch(/^Row 5 [^]*\n\| Row 54 .* whatever its number$/);
  });

  test("leaves out the spaces around a selection", () => {
    expect(quoteAt("One\n\n  two \nthree", 3, 12)).toEqual({ quote: "two", before: "One\n\n  ", after: " \nthree", near: 7 / 17 });
  });

  test("keeps the text around a quote without splitting a surrogate pair", () => {
    const text = `😀${"a".repeat(78)} word ${"b".repeat(78)}😀`;
    const at = text.indexOf("word");
    expect(quoteAt(text, at, at + 4)).toMatchObject({ before: `${"a".repeat(78)} `, after: ` ${"b".repeat(78)}` });
  });

  test("stays at its place while the text around it grows", () => {
    const now = `# New start\n\n${"More text with a limit in it. ".repeat(20)}\n\nThe old limit is ten seconds. Another limit follows.`;
    expect(follow("The old |limit| is ten seconds. Another limit follows.", now)).toEqual({ text: "limit", at: now.indexOf("limit is ten"), isSame: true });
  });

  test("stays where the words were when somebody rewrote them", () => {
    const before = "Every request to the server has to be signed. |It gives up after ten seconds.| Then the client tries once more.";
    expect(follow(before, "Every request to the server has to be signed. We wait for half a minute. Then the client tries once more.")).toEqual({
      text: "We wait for half a minute", at: 46, isSame: false,
    });
    expect(follow(before, "Every request to the server has to be signed. Then the client tries once more.")).toEqual({ text: "", at: 46, isSame: false });
    expect(follow(before, "Something else. It gives up after ten seconds, or later. The end.")?.text).toBe("It gives up after ten seconds");
    expect(follow(before, "Nothing of it is left.")).toBeNull();
  });

  test("isn't misled by the same word elsewhere when the one that was meant is changed", () => {
    const text = "The first timeout is short.\n\nThe second |timeout| is longer than the first, and it ends the call.";
    const now = (change: (text: string) => string) => follow(text, change(text.replaceAll("|", "")));
    const second = "The first timeout is short.\n\nThe second ";
    expect(now((it) => it.replace("second timeout", "second limit"))).toEqual({ text: "limit", at: second.length, isSame: false });
    expect(now((it) => it.replace("second timeout", "second"))).toMatchObject({ text: "", isSame: false });
    expect(now((it) => it.replace("second timeout is", "second, much longer timeout is"))).toEqual({
      text: "timeout", at: second.length - 1 + ", much longer ".length, isSame: true,
    });
    // It is still the same one if a long text was put in right before it, or if the sentence is somewhere else now.
    const added = "The second one follows. ".repeat(20);
    expect(now((it) => it.replace("The second", `${added}The other`))).toMatchObject({ text: "timeout", at: second.length + added.length - 1, isSame: true });
    const [first, other] = text.replace(/\|/g, "").split("\n\n") as [string, string];
    expect(now(() => `${other}\n\n${"Something new. ".repeat(20)}\n\n${first}`)).toMatchObject({ text: "timeout", at: 11, isSame: true });
  });

  test("finds what is left of the words when their neighbours were changed along with them", () => {
    const cards = (...all: string[]) => `The numbers of this week are still open.\n${all.join("\n")}\nAll of them are counted at midnight.`;
    const errors = cards("Users\n1204", "|Errors\n17|", "Cost\n90");
    const follows = (...all: string[]) => follow(errors, cards(...all))?.text;
    expect(follows("Users\n1210", "Errors\n19", "Cost\n91")).toBe("Errors\n19");
    expect(follows("Visitors\n5000", "Users\n1210", "Errors\n19", "Cost\n91")).toBe("Errors\n19");
    // Only whole words are taken for changed ones.
    expect(follow("Outside of the |Monthly report| there is nothing to see here.", "Outside of the Quarterly report there is nothing to see here.")?.text).toBe("Quarterly report");
    expect(follow("Since midnight there were 1204 |orders| and most of them are open.", "Since midnight there were 1210 parcels and most of them are open.")?.text).toBe("parcels");
  });

  test("marks all of a long passage of which a part was changed", () => {
    const passage = Array.from({ length: 60 }, (_, i) => `sentence number ${i} of it.`).join(" ");
    const text = `Something stands before it. ${passage} What comes after it has more than a few letters.`;
    const quote = quoteAt(text, 28, 28 + passage.length);
    const now = text.replace("number 3 of it", "number three").replace("number 50 of", "number fifty of");
    const found = findQuote(now, quote)!;
    expect(found.isSame).toBe(false);
    expect(now.slice(found.from, found.to)).toStartWith("sentence number 0 of it. sentence number 1");
    expect(now.slice(found.from, found.to)).toEndWith("sentence number 59 of it");
  });

  test("finds signs without any letters", () => {
    expect(findQuote("a → b → c", { quote: "→", near: 0.7 })).toEqual({ from: 6, to: 7, isSame: true, isClear: false });
    expect(findQuote("a b", { quote: "→" })).toBeNull();
    expect(findQuote("a b", { quote: " " })).toBeNull();
    expect(findQuote("", { quote: "a" })).toBeNull();
  });

  test("copes with letters that get longer in lower case, and with other scripts", () => {
    expect(findQuote("İstanbul und Straße", { quote: "Straße" })).toMatchObject({ from: 13, to: 19, isSame: true });
    expect(findQuote("これは日本語の文章です", { quote: "日本語" })).toMatchObject({ from: 3, to: 6, isSame: true });
  });

  test("takes no long time in a long text with the same words again and again", () => {
    const text = "the same line again and again and again\n".repeat(25_000);
    const at = 40 * 12_345 + 4;
    const started = performance.now();
    const find = quoteFinder(text);
    expect(find(quoteAt(text, at, at + 4))?.from).toBe(at);
    expect(find({ ...quoteAt(text, at, at + 4), quote: "gone words" })).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
