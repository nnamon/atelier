import { describe, expect, test } from "bun:test";
import katex from "katex";
import {
  findTaskMarks,
  namesIn,
  provideKatex,
  renderUnsanitizedMarkdown,
  slugifyHeading,
  splitFrontmatter,
  urlResolver,
} from "../src/lib/markdown.js";
import { ownAddresses } from "../src/lib/ownAddress.js";

describe("splitFrontmatter", () => {
  test("reads scalars, quoted values, and lists", () => {
    const { properties, body } = splitFrontmatter(`---\ntitle: "My Doc"\ntags: [a, b]\nowners:\n  - Ada\n  - Lin\nempty:\n---\n# Hi`);
    expect(properties).toEqual([["title", "My Doc"], ["tags", "a, b"], ["owners", "Ada, Lin"]]);
    expect(body).toBe("# Hi");
  });
  test("leaves documents that merely open with a rule alone", () => {
    for (const src of ["---\n\n# Title\n\n---\nbody", "text\n---\na: b\n---", "---\nno closing: rule"]) {
      expect(splitFrontmatter(src)).toEqual({ properties: [], body: src });
    }
  });
});

test("heading slugs match GitHub", () => {
  expect(slugifyHeading("What's new in v0.1.0?")).toBe("whats-new-in-v010");
  expect(slugifyHeading("A & B")).toBe("a--b");
  expect(slugifyHeading("日本語 タイトル")).toBe("日本語-タイトル");
});

test("findTaskMarks finds every task marker and skips fenced code", () => {
  const src = "- [ ] one\n  1. [x] two\n```md\n- [ ] not a task\n```\n> * [X] three\n- [link](x)\n- [ ]\n- plain [ ] text";
  expect(findTaskMarks(src).map((i) => src.slice(i - 1, i + 2))).toEqual(["[ ]", "[x]", "[X]"]);
});

test("urlResolver finds the other files, assets and shared files, and nothing else", () => {
  const names = namesIn({
    files: { "index.md": "# Doc", "img/logo.svg": "<svg/>", "data/table.csv": "a,ü" },
    entryFile: "index.md",
    assets: [{ filename: "my chart.png", url: "/blob/1" }],
    projectFiles: [{ path: "img/a.png", url: "/blob/2" }],
  });
  const resolve = urlResolver(names);
  expect(resolve("my%20chart.png")).toBe("/blob/1");
  expect(resolve("./assets/my chart.png")).toBe("/blob/1");
  expect(resolve("img/my chart.png")).toBe("/blob/1");
  expect(resolve("@project/img/a.png")).toBe("/blob/2");
  expect(resolve("/img/logo.svg?v=2")).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
  expect(resolve("data/table.csv")).toBe("data:text/plain;charset=utf-8,a%2C%C3%BC");
  for (const other of ["https://x.test/a.png", "100%.png", "#part", "", "index.md", "@project/logo.svg", "constructor"]) {
    expect(resolve(other)).toBeNull();
  }

  const inherited = { files: { "index.md": "", constructor: "a" }, entryFile: "index.md", assets: [], projectFiles: [] };
  expect(urlResolver(namesIn(inherited))("constructor")).toBe("data:text/plain;charset=utf-8,a");

  // The link gives the name to download it under, as its address has none.
  expect(renderUnsanitizedMarkdown("[Data](data/table.csv)", { resolveUrl: resolve })).toContain(
    'href="data:text/plain;charset=utf-8,a%2C%C3%BC" download="table.csv">Data</a>'
  );
});

test("what a text has from this Atelier is found at the address that is open here", () => {
  ownAddresses.push("http://studio.tail1.ts.net:4173", "http://localhost", "http://localhost:4173");
  const cases = [
    ["[Plan](http://Studio.tail1.ts.net:4173/a/plan?v=2#goals)", '<a href="/s/plan?v=2#goals">Plan</a>'],
    ["http://localhost:4173/p/garden", '<a href="/p/garden">http://localhost:4173/p/garden</a>'],
    ['<a href="http://localhost:4173/s/plan" target="_blank">Plan</a>', '<a href="/s/plan" target="_blank">Plan</a>'],
    ["![Sun](http://localhost:4173/blob/1/sun.png)", '<img src="/blob/1/sun.png" alt="Sun"'],
    ["[Sun](http://localhost:4173/blob/1/sun.png)", '<a href="/blob/1/sun.png" target="_blank"'],
  ];
  for (const [text, html] of cases) expect(renderUnsanitizedMarkdown(text!, { linkBase: "/s/" })).toContain(html!);
  // Other projects have servers on this computer too, and some on the same port.
  for (const other of ["http://localhost:4173/", "http://localhost:4173/docs/a/plan", "http://localhost:41730/a/plan", "http://localhost:4173.test/a/plan"]) {
    expect(renderUnsanitizedMarkdown(`[Other](${other})`)).toContain(`<a href="${other}" target="_blank"`);
  }
  ownAddresses.length = 0;
});

test("every rendered block carries the source line it starts on", () => {
  const src = [
    "---",
    "owner: Ada",
    "---",
    "",
    "# L5 title",
    "",
    "L7 paragraph[^n]",
    "still the same paragraph",
    "",
    "$$",
    "a = b",
    "$$",
    "",
    "- L14 item",
    "- [ ] L15 task",
    "  - L16 nested",
    "",
    "",
    "> L19 quote",
    "",
    "> [!TIP]",
    "> body",
    "",
    "| L24 | head |",
    "| --- | --- |",
    "| L26 | row |",
    "| L27 | row |",
    "",
    "```ts",
    "code()",
    "```",
    "",
    "[^n]: a footnote",
    "",
    "1. L35 loose",
    "",
    "   L37 second paragraph",
    "",
    "2. L39 loose",
    "",
    "## L41 heading",
  ].join("\n");
  const html = renderUnsanitizedMarkdown(src);
  const found = new Map([...html.matchAll(/data-line="(\d+)"[^>]*>(?:\s|<[^>]+>)*L(\d+)/g)].map((m) => [Number(m[2]), Number(m[1])]));
  for (const line of [5, 7, 14, 15, 16, 19, 24, 26, 27, 35, 37, 39, 41]) expect([line, found.get(line)]).toEqual([line, line]);
  expect(html).toContain('<pre data-line="29">');
  expect(html).toContain('data-tone="tip" data-line="21"');
});

test("knows the line of every block, whatever is before it and however often it is rendered", () => {
  // A block says which line it is on: `L4` stands on line 4.
  const texts = {
    "a paragraph in an item": "- L1 a\n  b\n  c:\n  - L4 nested\n  - L5 nested\n\nL7",
    "loose items": "- L1 a\n  b:\n\n  - L4 nested\n\n  - L6 nested\n\nL8",
    "several levels": "1. L1 a\n   b\n   1. L3 c\n      d\n      - L5 e\n   2. L6 f\n2. L7 g\n\nL9",
    "definitions of links": "L1\n\n[x]: http://a.test\n[y]: http://a.test\n\nL6 [x]",
    "blank lines at the start": "\n\nL3\n\nL5",
    "properties and a blank line": "---\na: b\n---\n\nL5\n\nL7",
    footnotes: "L1[^a]\n\n[^a]: Note\n    more\n\nL6",
    formulas: "L1\n\n$$\nx\ny\n$$\n\n- $$x\n  y$$\n- L10\n\n\\[\nz\n\\]\n\nL16",
    comments: "L1\n\n<!-- a\nb\n-->\n\nL7",
    "Windows line ends": "L1\r\n\r\n- L3\r\n- L4\r\n\r\nL6",
    "the same words again": "same\n\nsame\n\n- same\n- same\n\nL8",
    "blank lines with spaces": "- L1\n   \n  L3\n  \n- L5\n\nL7",
    "code twice": "```\na\n```\n\n```\na\n```\n\nL9",
    "items without text": "-\n- L2\n\nL4",
  };
  for (const times of [1, 2, 3]) {
    for (const [name, text] of Object.entries(texts)) {
      const blocks = [...renderUnsanitizedMarkdown(text).matchAll(/data-line="(\d+)"[^>]*>(?:\s|<(?![^>]*data-line)[^>]+>)*L(\d+)/g)];
      expect([times, name, blocks.length > 0, blocks.filter(([, line, is]) => line !== is).map(([, line, is]) => `L${is} says ${line}`)]).toEqual([
        times, name, true, [],
      ]);
    }
  }
});

test("counts the lines of a slide from the start of its file", () => {
  const html = renderUnsanitizedMarkdown("# L12\n\n- L14\n- L15\n", { firstLine: 12 });
  expect([...html.matchAll(/data-line="(\d+)"[^>]*>(?:\s|<[^>]+>)*L(\d+)/g)].map(([, line, is]) => [line, is])).toEqual([["12", "12"], ["14", "14"], ["15", "15"]]);
});

test("shows formulas in the notations of TeX, and leaves escaped brackets alone", () => {
  const formulas = (text: string) => (renderUnsanitizedMarkdown(text).match(/data-math-pending|class="katex"/g) ?? []).length;
  for (const text of [
    "Let \\(x\\) be", "\\(O(n)\\)", "$x^2$", "\\[\n\\frac{a}{b}\n\\]", "Text:\n\\[ a = b \\].", "- \\[ a = b \\]", "> \\[\n> a = b\n> \\]", "$$\na\n$$",
  ]) {
    expect([text, formulas(text)]).toEqual([text, 1]);
  }
  for (const text of [
    "f\\(value\\)", "\\[1\\]", "\\[1, 2\\]", "\\[See the notes\\]", "a \\[ b = c \\] d", "`\\(x\\)`", "```\n\\[\nx\n\\]\n```", "$5 to $10", "\\\\(x\\\\)", "\\[ a\n\nb \\]",
  ]) {
    expect([text, formulas(text)]).toEqual([text, 0]);
  }
  expect(renderUnsanitizedMarkdown("\\[1\\] A source")).toContain("[1] A source");
});

/** What is rendered, with each formula as `«x»`, or as `«D x»` when it stands alone. */
function withFormulas(text: string): string {
  const renderToString = (tex: string, options?: { displayMode?: boolean }) => `«${options?.displayMode ? "D " : ""}${tex}»`;
  provideKatex({ ...katex, renderToString });
  const html = renderUnsanitizedMarkdown(text);
  provideKatex(katex);
  return html;
}

test("shows formulas in GitHub's notations too", () => {
  expect(withFormulas("So $`\\sqrt{x}`$ is")).toContain("So «\\sqrt{x}» is");
  expect(withFormulas("```math\na\\\\\nb\n```")).toContain('<p data-line="1"><span class="md-math">«D a\\\\\nb»</span></p>');
  expect(withFormulas("- item\n\n  ```math\n  x\n  ```")).toContain('<p data-line="3"><span class="md-math">«D x»</span></p>');
  // Code is no part of a formula.
  for (const text of ["$A=`x`;$B", "`ps` $$ and `kill` $$"]) expect(withFormulas(text)).not.toContain("«");
});

test("looks for no formulas in addresses, descriptions and tags", () => {
  const cases: Array<[source: string, rendered: string]> = [
    ["[x](/users?$filter=a&$top=5)", 'href="/users?$filter=a&amp;$top=5"'],
    ["https://x.y/?$filter=a&$top=5 or $x$", 'href="https://x.y/?$filter=a&amp;$top=5"'],
    ["https://x.y/?$filter=a&$top=5 or $x$", "</a> or «x»"],
    ["[x](https://x.y \"a $b$\") $c$", 'title="a $b$"'],
    ["![An area $x^2$](a.png)", 'alt="An area $x^2$"'],
    ["![An area $$x^2$$](a.png)", 'alt="An area $$x^2$$"'],
    ['<a href="/?q=$a$b">$c$</a>', '<a href="/?q=$a$b">«c»</a>'],
    ["[$x$](https://x.y)", ">«x»</a>"],
    ["$E[X](t)$", "«E[X](t)»"],
    ["$a<b$ and $c>d$", "«a<b» and «c>d»"],
    ["$\\href{https://x.y}{z}$", "«\\href{https://x.y}{z}»"],
    ["[0,1](see $x$)", "[0,1](see «x»)"],
  ];
  for (const [source, rendered] of cases) expect([source, withFormulas(source)]).toEqual([source, expect.stringContaining(rendered)]);
});

test("a heading with a formula keeps its address when another formula is added above", () => {
  const heading = "## Energy $E=mc^2$";
  for (const text of [heading, `$a$\n\n${heading}`]) expect(renderUnsanitizedMarkdown(text)).toContain('data-slug="energy-emc2"');
  expect(renderUnsanitizedMarkdown("[[other#Energy $E=mc^2$]]")).toContain('href="/a/other#energy-emc2"');
});

test("two dollars that belong to no formula spoil only their own paragraph", () => {
  const html = withFormulas("US$$ 5\n\n$$x$$\n\ntext\n\n$$\ny\n$$").replace(/<\/?(?:span|p)[^>]*>/g, "");
  expect(html).toBe("US$$ 5\n«D x»\ntext\n«D y»\n");
});

test("a text can name what stands in for its code and formulas", () => {
  const text = "@@MATH_0@@ @@SHIELD_0@@ $x$ `@@MATH_1@@`\n\n```\n@@SHIELD_1@@ @@MATH_2@@\n```";
  const html = withFormulas(text);
  expect(html).toContain("@@MATH_0@@ @@SHIELD_0@@ «x» <code>@@MATH_1@@</code>");
  expect(html).toContain("@@SHIELD_1@@ @@MATH_2@@\n</code>");
});
