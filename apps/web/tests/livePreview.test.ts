import { describe, expect, test } from "bun:test";
import { detectMarkdownBlocks, overviewOf } from "../src/lib/blockPreview.js";
import { buildPreview } from "../src/lib/livePreview.js";
import { editorState, shownText } from "./shownText.js";

const SAMPLE_RFC = `# RFC-01: Repository Sync

> **Note:** Testing *italic*, **bold**, ~~strike~~, \`inline code\`, [links](https://example.com), and $E = mc^2$ without breaking $100 and $200 or 2 * 3 * 4.

- [x] Ship **v0.0.1** with \`CRDT\` sync
- [ ] Add Obsidian Live Preview
- Regular bullet item

---

| Option | Pros | Cons |
| :--- | --- | --- |
| Manual sync | Safe | Extra click |
| Auto PR | Fast | Noisy |

\`\`\`mermaid
graph LR
  A[Atelier] --> B[Git Repo]
\`\`\`

\`\`\`ts
const x = 42;
\`\`\`

$$
\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}
$$
`;

describe("Obsidian Live Preview Markdown", () => {
  test("detectMarkdownBlocks classifies tables, mermaid, code, and display math accurately", () => {
    const blocks = detectMarkdownBlocks(SAMPLE_RFC);
    expect(blocks.map((b) => b.type)).toEqual(["table", "mermaid", "code", "math"]);

    const [table, mermaid, code, math] = blocks;
    expect(table!.content).toContain("| Option | Pros | Cons |");
    expect(table!.content).toContain("| Auto PR | Fast | Noisy |");
    expect(mermaid!.lang).toBe("mermaid");
    expect(mermaid!.content).toContain("A[Atelier] --> B[Git Repo]");
    expect(code!.lang).toBe("ts");
    expect(code!.content).toBe("const x = 42;");
    expect(math!.content).toContain("\\frac{n(n+1)}{2}");
  });

  test("detectMarkdownBlocks handles single-line display math and unclosed fences safely", () => {
    const doc = "$$a^2 + b^2 = c^2$$\n\n```ts\nunclosed fence";
    const blocks = detectMarkdownBlocks(doc);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe("math");
    expect(blocks[0]!.content).toBe("a^2 + b^2 = c^2");
  });

  test("finds the same formulas as the Reading view", () => {
    const found = (doc: string) => detectMarkdownBlocks(doc).map(({ type, content }) => [type, content]);
    expect(found("```math\nx\n```")).toEqual([["math", "x"]]);
    expect(found("$$\n\ntext\n\n$$\ny\n$$")).toEqual([["math", "y"]]);
  });

  test("shows a document as the Reading view does", () => {
    const cases: Array<[source: string, shown: string]> = [
      ["## A **bold** heading ##", "A bold heading "],
      ["Old heading\n---", "Old heading\n"],
      ["**bold `code` and [link](https://x.y)**", "bold code and link"],
      ["***both***, __bold__, _italic_, *a `b`*, ~~gone~~", "both, bold, italic, a b, gone"],
      ["**bold over\ntwo lines**", "bold over\ntwo lines"],
      ["\\*literal\\* and 2 * 3 * 4 and snake_case_name", "*literal* and 2 * 3 * 4 and snake_case_name"],
      ["`**not bold**` and `$PATH` and `[[no-link]]`", "**not bold** and $PATH and [[no-link]]"],
      ["[a](https://x.y \"Title\") <https://x.y> https://x.y", "a https://x.y https://x.y"],
      ["[a][ref] [ref] [no] [ ]\n\n[ref]: https://x.y", "a ref [no] [ ]\n\n[ref]: https://x.y"],
      ["[[other-page]] [[other-page#part|label]]", "other-page label"],
      ["A note[^1].", "A note1."],
      ["- one\n  - two\n    more\n- [x] done\n- [ ] open", "•one\n•two\nmore\ndone\nopen"],
      ["1. one\n2. two\n   ```sh\n   ls\n   ```", "1.one\n2.two\n```sh\nls\n```"],
      ["> quote\n> > inner\n> - item", "quote\ninner\n•item"],
      ["> [!WARNING]\n> Hot", "Warning\nHot"],
      ["> [!tip] Cold water\n> helps", "Cold water\nhelps"],
      ["H<sub>2</sub>O <kbd>K</kbd> <id> a<br>b", "H2O K <id> a b"],
      ["Costs $5 to $10.", "Costs $5 to $10."],
      ["Let \\(x^2\\) be", "Let  be"],
      ["Escaped \\(only words\\)", "Escaped (only words)"],
      ["So $`x^2`$ is and https://x.y/?$a=1&$b=2", "So  is and https://x.y/?$a=1&$b=2"],
      ["Line\\\nbreak", "Line\nbreak"],
      ["---\ntitle: A *b*\n---\n\nText", "---\ntitle: A *b*\n---\n\nText"],
      ["    indented **code**", "    indented **code**"],
      ["```\n# no heading **here**\n```", "```\n# no heading **here**\n```"],
      ["![A chart](chart.png)", ""],
    ];
    for (const [source, shown] of cases) expect([source, shownText(source)]).toEqual([source, shown]);
  });

  test("shows the source of what the cursor is at, and of nothing else", () => {
    const cases: Array<[source: string, shown: string]> = [
      ["A **bo|ld** and **other**", "A **bold** and other"],
      ["A **bold**| word", "A **bold** word"],
      ["A **bold** wo|rd", "A bold word"],
      ["# Head|ing\n\n# Other", "# Heading\n\nOther"],
      ["- one tw|o\n- three", "•one two\n•three"],
      ["-| one\n- three", "- one\n•three"],
      ["- [x|] one\n- [ ] two", "- [x] one\ntwo"],
      ["> quo|te\n> more", "> quote\nmore"],
      ["A [li|nk](https://x.y)", "A [link](https://x.y)"],
      ["[[other|-page]]", "[[other-page]]"],
      ["$x^|2$", "$x^2$"],
      ["\\(x^|2\\)", "\\(x^2\\)"],
    ];
    for (const [source, shown] of cases) {
      const cursor = source.indexOf("|");
      expect([source, shownText(source.replace("|", ""), cursor)]).toEqual([source, shown]);
    }
  });

  test("strikes through the text of checked tasks", () => {
    const struck = (doc: string) => {
      const parts: string[] = [];
      for (const it = buildPreview(editorState(doc), [{ from: 0, to: doc.length }]).iter(); it.value; it.next()) {
        if (it.value.spec.class === "obs-task-done") parts.push(doc.slice(it.from, it.to));
      }
      return parts;
    };
    expect(struck("- [x] one **two**\n- [ ] three\n- four\n1. [X] five\n- [x]")).toEqual(["one **two**", "five"]);
  });

  test("a selection opens only what holds all of it, or the text would move under the mouse", () => {
    const doc = "One **bold** word\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nLast";
    const marksShown = (anchor: number, head: number) => {
      const state = editorState(doc, { cursor: 0 }).update({ selection: { anchor, head } }).state;
      let n = 0;
      for (const it = buildPreview(state, [{ from: 0, to: doc.length }]).iter(); it.value; it.next()) if (it.value.spec.class === "obs-syntax") n++;
      return n;
    };
    expect(marksShown(6, 10)).toBeGreaterThan(0);
    expect(marksShown(2, doc.length - 1)).toBe(0);
  });

  test("works with the cursor anywhere, whatever is selected and however little is visible", () => {
    const all = `---\ntitle: x\n---\n\n${SAMPLE_RFC}\n> [!NOTE]\n> - a [b][c] ![d](e.png)\n\n- - x\n  1. y\n\n**a\nb** <b>c\nd</b> &nbsp; [e\nf](g)\n\n[c]: d\n`;
    let state = editorState(all, { cursor: 0 });
    for (let at = 0; at <= all.length; at++) {
      state = state.update({ selection: { anchor: at, head: Math.min(all.length, at + (at % 3) * 40) } }).state;
      const from = state.doc.lineAt(at).from;
      buildPreview(state, [{ from, to: Math.min(all.length, from + 200) }]);
      buildPreview(state, [{ from: 0, to: 30 }, { from: 90, to: all.length }]);
    }
    expect(state.doc.toString()).toBe(all);
  });

  test("reads a document once, not with every move of the cursor", () => {
    const state = editorState(SAMPLE_RFC, { cursor: 0 });
    expect(overviewOf(state.update({ selection: { anchor: 5 } }).state)).toBe(overviewOf(state));
    expect(overviewOf(state.update({ changes: { from: 0, insert: "x" } }).state)).not.toBe(overviewOf(state));
  });
});
