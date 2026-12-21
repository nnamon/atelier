import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import {
  buildInlineDecorationsForState,
  detectMarkdownBlocks,
  obsidianLivePreviewExtension,
} from "../src/lib/obsidianMarkdown.js";
import {
  buildCollabOverlayDecorations,
  obsidianCollabOverlayExtension,
  setCollabOverlayEffect,
} from "../src/lib/obsidianCollabOverlay.js";
import { actorInitials, colorForAuthor, shortActorLabel } from "../src/lib/actor.js";
import { findBestSourceLine, snippetFromSourceLine } from "../src/lib/readingAnchor.js";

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

  test("EditorState with obsidianLivePreviewExtension updates cursor across every block without throwing", () => {
    let state = EditorState.create({
      doc: SAMPLE_RFC,
      extensions: [obsidianLivePreviewExtension("light")],
    });

    // Sweep cursor across start, middle of every block, and end of document
    const blocks = detectMarkdownBlocks(SAMPLE_RFC);
    for (const blk of blocks) {
      state = state.update({ selection: { anchor: blk.from } }).state;
      state = state.update({ selection: { anchor: Math.floor((blk.from + blk.to) / 2) } }).state;
      state = state.update({ selection: { anchor: blk.to } }).state;
    }
    state = state.update({ selection: { anchor: 0 } }).state;
    expect(state.doc.toString()).toBe(SAMPLE_RFC);
  });

  test("buildInlineDecorationsForState builds valid sorted RangeSets for every cursor position", () => {
    const complex = [
      "# **Bold Heading** with `code` and [link](https://navuln.dev)",
      "- [x] **Done** task with *italic*, ~~strike~~, `code`, and $x^2$",
      "- [ ] Open task costing $100 and $200 (2 * 3 * 4)",
      "> **Quoted** line with *emphasis*",
      "---",
      "Plain paragraph with `**literal**` and **real bold**.",
    ].join("\n");

    let state = EditorState.create({
      doc: complex,
      extensions: [obsidianLivePreviewExtension("dark")],
    });

    // Test read-only / inactive and cursor on EVERY line of the document
    const fullRange = [{ from: 0, to: complex.length }];
    for (let ln = 1; ln <= state.doc.lines; ln++) {
      const line = state.doc.line(ln);
      state = state.update({ selection: { anchor: line.from } }).state;
      const decos = buildInlineDecorationsForState(state, fullRange);
      expect(decos.size).toBeGreaterThan(0);

      state = state.update({ selection: { anchor: Math.floor((line.from + line.to) / 2) } }).state;
      const decosMid = buildInlineDecorationsForState(state, fullRange);
      expect(decosMid.size).toBeGreaterThan(0);
    }
  });

  test("buildCollabOverlayDecorations creates non-blocking highlights, author pills, and remote presence cleanly", () => {
    const state = EditorState.create({
      doc: SAMPLE_RFC,
      extensions: [obsidianLivePreviewExtension("light"), obsidianCollabOverlayExtension()],
    });

    const decos = buildCollabOverlayDecorations(state, {
      activeFile: "index.md",
      activeAnnotationId: "ann_1",
      pinNumbers: new Map([
        ["ann_1", 1],
        ["ann_2", 2],
      ]),
      annotations: [
        {
          id: "ann_1",
          artifactId: "art_1",
          revisionId: "rev_1",
          authorType: "agent",
          authorLabel: "T3 Agent",
          status: "open",
          anchor: { type: "text", quote: "Repository Sync", line: 1 },
          body: "Check sync boundary",
          replies: [],
          createdAt: new Date().toISOString(),
          resolvedAt: null,
        },
        {
          id: "ann_2",
          artifactId: "art_1",
          revisionId: "rev_1",
          authorType: "human",
          authorLabel: "Anonymous Narwhal",
          status: "open",
          anchor: { type: "text", quote: "Repository Sync", line: 1 },
          body: "Agree with this direction",
          replies: [],
          createdAt: new Date().toISOString(),
          resolvedAt: null,
        },
      ],
      remotePresence: [
        {
          actorId: "agent:T3",
          actorType: "agent",
          label: "T3 Agent",
          color: "#16A34A",
          activeView: "canvas",
          activeFile: "index.md",
          activeLine: 1,
          status: "Edited index.md · L1",
          updatedAt: Date.now(),
        },
        {
          actorId: "ws_2",
          actorType: "human",
          label: "Anonymous Otter",
          color: "#000;background:url(evil)",
          activeView: "canvas",
          activeFile: "index.md",
          activeLine: 3,
          status: "L3 · RFC-01",
          updatedAt: Date.now(),
        },
      ],
    });
    expect(decos.size).toBeGreaterThan(0);

    // StateField effect update should never throw
    const updated = state.update({
      effects: setCollabOverlayEffect.of({
        activeFile: "index.md",
        activeAnnotationId: "ann_2",
        pinNumbers: new Map([["ann_2", 1]]),
        annotations: [],
        remotePresence: [],
      }),
    }).state;
    expect(updated.doc.toString()).toBe(SAMPLE_RFC);

    // Actor helpers
    expect(shortActorLabel("Anonymous Narwhal")).toBe("Narwhal");
    expect(actorInitials("Anonymous Narwhal")).toBe("NA");
    expect(actorInitials("T3 Agent", "agent")).toBe("AI");
    expect(colorForAuthor("T3 Agent", "agent")).toBe("#16A34A");
  });

  test("readingAnchor maps rendered snippets and duplicate headings to exact source lines", () => {
    const doc = [
      "# Title",
      "",
      "## Summary",
      "Intro paragraph about the architecture.",
      "",
      "## Deep Dive",
      "Unique detailed probe finding `0x53414c54` on host board.",
      "",
      "## Summary",
      "Closing summary paragraph at the end.",
    ].join("\n");

    // Exact unique match
    expect(findBestSourceLine(doc, "Unique detailed probe finding 0x53414c54", 0.5)).toBe(7);
    // Disambiguates duplicate "## Summary" heading by scroll ratio
    expect(findBestSourceLine(doc, "Summary", 0.2)).toBe(3);
    expect(findBestSourceLine(doc, "Summary", 0.9)).toBe(9);
    // Derives clean normalized snippet from source line (skipping blank line)
    expect(snippetFromSourceLine(doc, 5)).toContain("deep dive");
  });
});
