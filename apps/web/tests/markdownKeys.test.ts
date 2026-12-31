import { describe, expect, test } from "bun:test";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type StateCommand } from "@codemirror/state";
import { markdownKeys } from "../src/lib/markdownKeys.js";

const [tab, bold, italic] = markdownKeys as Array<{ run: StateCommand; shift: StateCommand }>;

/** `|` stands for the cursor, or for both ends of a selection. */
function press(key: StateCommand, text: string): string {
  const [before, selected, after] = text.split("|") as [string, string, string?];
  const from = before.length;
  let state = EditorState.create({
    doc: text.replaceAll("|", ""),
    selection: after === undefined ? { anchor: from } : { anchor: from, head: from + selected.length },
    extensions: [markdown(), EditorState.allowMultipleSelections.of(true)],
  });
  key({ state, dispatch: (tr) => (state = tr.state) });
  const { from: start, to: end, empty } = state.selection.main;
  const doc = state.doc.toString();
  return empty ? `${doc.slice(0, start)}|${doc.slice(start)}` : `${doc.slice(0, start)}|${doc.slice(start, end)}|${doc.slice(end)}`;
}

describe("Tab in a document", () => {
  const cases: Array<[what: string, before: string, after: string]> = [
    ["puts an item under the one before", "- one\n- two|\n- three", "- one\n  - two|\n- three"],
    ["knows how wide a number is", "1. one\n2. two|", "1. one\n   1. two|"],
    ["knows how wide a long number is", "10. ten\n11. eleven|", "10. ten\n    1. eleven|"],
    ["joins items that are there already", "- one\n    - a\n- two|", "- one\n    - a\n    - two|"],
    ["goes on counting", "1. one\n   1. a\n   2. b\n2. two|", "1. one\n   1. a\n   2. b\n   3. two|"],
    ["leaves the first item where it is", "- one|\n- two", "- one|\n- two"],
    ["goes only one level deeper", "- one\n  - two|", "- one\n  - two|"],
    ["takes along what belongs to the item", "- one\n- two|\n  more\n\n  - a\n- b", "- one\n  - two|\n    more\n\n    - a\n- b"],
    ["moves all selected items", "- one\n- t|wo\n- thr|ee\n- four", "- one\n  - t|wo\n  - thr|ee\n- four"],
    ["moves a task", "- [ ] one\n- [x] two|", "- [ ] one\n  - [x] two|"],
    ["does nothing to a paragraph", "Some| text", "Some| text"],
    ["does not take other lists into account", "- one\n\nText\n\n- two|", "- one\n\nText\n\n- two|"],
    ["indents code, even if it looks like a list", "```yaml\n- one\n- two|\n```", "```yaml\n- one\n  - two|\n```"],
    ["understands tabs", "- one\n\t- a\n\t- b|", "- one\n\t- a\n      - b|"],
  ];
  test.each(cases)("%s", (_what, before, after) => expect(press(tab!.run, before)).toBe(after));

  const back: typeof cases = [
    ["takes an item out", "- one\n  - two|\n- three", "- one\n- two|\n- three"],
    ["takes an item out of a numbered one", "1. one\n   1. a|\n2. two", "1. one\n2. a|\n2. two"],
    ["takes along what belongs to the item", "- one\n  - two|\n    - a\n- b", "- one\n- two|\n  - a\n- b"],
    ["straightens a list that starts further in", "  - one|", "- one|"],
    ["leaves an item without a parent", "- one|", "- one|"],
    ["does nothing to a paragraph", "Some| text", "Some| text"],
  ];
  test.each(back)("with Shift: %s", (_what, before, after) => expect(press(tab!.shift, before)).toBe(after));

  test("undoes itself", () => {
    const text = "1. one\n   - x\n2. two|\n   text\n\n3. three";
    expect(press(tab!.shift, press(tab!.run, text)).replace("|", "")).toBe(text.replace("|", ""));
  });
});

describe("bold and italic", () => {
  const cases: Array<[what: string, key: "bold" | "italic", before: string, after: string]> = [
    ["a word", "bold", "A |big| bird", "A **|big|** bird"],
    ["a word", "italic", "A |big| bird", "A *|big|* bird"],
    ["a word that was bold", "bold", "A **|big|** bird", "A |big| bird"],
    ["a selection with its marks", "bold", "A |**big**| bird", "A |big| bird"],
    ["a bold word", "italic", "A **|big|** bird", "A ***|big|*** bird"],
    ["a bold and italic word", "italic", "A ***|big|*** bird", "A **|big|** bird"],
    ["a bold and italic word", "bold", "A ***|big|*** bird", "A *|big|* bird"],
    ["a word in underscores", "italic", "A _|big|_ bird", "A |big| bird"],
    ["part of something bold", "bold", "A **very |big| bird**", "A very |big| bird"],
    ["a word with the space after it", "bold", "A |big |bird", "A **|big|** bird"],
    ["words around something bold", "bold", "|A **big** bird|", "**|A big bird|**"],
    ["several paragraphs", "bold", "|One\n\n- two\n- [ ] three\n# Four|", "**|One**\n\n- **two**\n- [ ] **three**\n# **Four|**"],
    ["only spaces", "bold", "A|  |bird", "A|  |bird"],
    ["the word the cursor is in", "bold", "A bi|g bird", "A **bi|g** bird"],
    ["the bold word the cursor is in", "bold", "A **bi|g** bird", "A bi|g bird"],
    ["what comes next", "bold", "A |", "A **|**"],
    ["what comes next, after all not", "bold", "A **|**", "A |"],
    ["what comes next, both", "italic", "A **|**", "A ***|***"],
    ["the end of what was typed", "bold", "A **big|**", "A **big**|"],
    ["the end of what was typed in both", "italic", "A ***big|***", "A ***big***|"],
    ["more of what was bold", "bold", "A **big**|", "A **big|**"],
    ["more before what was bold", "bold", "A |**big**", "A **|big**"],
    ["the bold words the cursor is between", "bold", "A **very| big** bird", "A very| big bird"],
  ];
  test.each(cases)("%s: %s", (_what, key, before, after) => expect(press((key === "bold" ? bold : italic)!.run, before)).toBe(after));

  test("is taken back by the same key", () => {
    const texts = ["A |big| bird", "A |big |bird", "|One\n\n- two\n- [ ] three\n# Four|", "A bi|g bird", "A |", "|One *two* three|"];
    for (const text of texts) {
      for (const key of [bold!, italic!]) {
        const words = (it: string) => it.replaceAll("|", "").replace(text.includes("*") ? /\*/g : "", "");
        expect(words(press(key.run, press(key.run, text)))).toBe(words(text));
      }
    }
  });

  test("several words at once", () => {
    let state = EditorState.create({
      doc: "one two three",
      selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(8, 13)]),
      extensions: [markdown(), EditorState.allowMultipleSelections.of(true)],
    });
    bold!.run({ state, dispatch: (tr) => (state = tr.state) });
    expect(state.doc.toString()).toBe("**one** two **three**");
  });

  test("leaves a text alone that nobody may change", () => {
    const state = EditorState.create({ doc: "one", selection: { anchor: 0, head: 3 }, extensions: [markdown(), EditorState.readOnly.of(true)] });
    for (const { run, shift } of [tab!, bold!, italic!]) {
      for (const key of [run, shift]) expect(key?.({ state, dispatch: () => expect.unreachable() }) ?? false).toBe(false);
    }
  });
});
