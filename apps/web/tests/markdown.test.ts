import { describe, expect, test } from "bun:test";
import { findTaskMarks, slugifyHeading, splitFrontmatter, renderUnsanitizedMarkdown, splitMarkdownSlides, urlResolver } from "../src/lib/markdown.js";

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

test("deck frontmatter does not become a slide", () => {
  expect(splitMarkdownSlides("---\ntitle: X\n---\n# One\n\n---\n\n# Two")).toEqual(["# One", "# Two"]);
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
  const resolve = urlResolver({
    files: { "index.md": "# Doc", "img/logo.svg": "<svg/>", "data/table.csv": "a,ü" },
    entryFile: "index.md",
    assets: [{ filename: "my chart.png", url: "/blob/1" }],
    projectFiles: [{ path: "img/a.png", url: "/blob/2" }],
  });
  expect(resolve("my%20chart.png")).toBe("/blob/1");
  expect(resolve("./assets/my chart.png")).toBe("/blob/1");
  expect(resolve("img/my chart.png")).toBe("/blob/1");
  expect(resolve("@project/img/a.png")).toBe("/blob/2");
  expect(resolve("/img/logo.svg?v=2")).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
  expect(resolve("data/table.csv")).toBe("data:text/plain;charset=utf-8,a%2C%C3%BC");
  for (const other of ["https://x.test/a.png", "100%.png", "#part", "", "index.md", "@project/logo.svg", "constructor"]) {
    expect(resolve(other)).toBeNull();
  }

  // The link gives the name to download it under, as its address has none.
  expect(renderUnsanitizedMarkdown("[Data](data/table.csv)", { resolveUrl: resolve })).toContain(
    'href="data:text/plain;charset=utf-8,a%2C%C3%BC" download="table.csv">Data</a>'
  );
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
