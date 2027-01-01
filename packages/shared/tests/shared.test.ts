import { describe, expect, it } from "bun:test";
import {
  AnchorSchema,
  MAX_SELECTOR,
  MAX_TAG_NAME,
  SlugSchema,
  computeTreeDiff,
  diffInlineTokens,
  diffLines,
  firstLines,
  formatFeedbackPrompt,
  normalizeFilePath,
  pairDiffLines,
  type AnnotationAnchor,
  type AnnotationThread,
} from "../src/index.js";

describe("@atelier/shared", () => {
  it("cuts a long text at the end of a line, or anywhere when there is no line end nearby", () => {
    expect(firstLines("one\ntwo\nthree", 100)).toBe("one\ntwo\nthree");
    expect(firstLines("one\ntwo\nthree", 9)).toBe("one\ntwo");
    expect(firstLines("a\n" + "b".repeat(50), 20)).toBe("a\n" + "b".repeat(18));
  });

  it("normalizes safe relative paths and rejects traversal/control chars", () => {
    expect(normalizeFilePath("/App.tsx")).toBe("App.tsx");
    expect(normalizeFilePath("src\\components\\Deck.tsx")).toBe("src/components/Deck.tsx");
    expect(normalizeFilePath("notes.v1..v2.md")).toBe("notes.v1..v2.md");

    expect(() => normalizeFilePath("../secret.txt")).toThrow();
    expect(() => normalizeFilePath("a/../b.ts")).toThrow();
    expect(() => normalizeFilePath("./foo.ts")).toThrow();
    expect(() => normalizeFilePath("bad\nname.ts")).toThrow();
  });

  it("validates slugs strictly", () => {
    expect(SlugSchema.safeParse("chassis-3d-deck").success).toBe(true);
    expect(SlugSchema.safeParse("a/b").success).toBe(false);
    expect(SlugSchema.safeParse('bad"quote').success).toBe(false);
    expect(SlugSchema.safeParse("x").success).toBe(false);
  });

  it("rejects a CSS selector or tag name that is too long instead of truncating it", () => {
    const longest = { selector: `#${"a".repeat(MAX_SELECTOR - 1)}`, tagName: "x".repeat(MAX_TAG_NAME) };
    expect(AnchorSchema.parse({ type: "element", ...longest })).toEqual({ type: "element", ...longest });
    for (const [name, value] of Object.entries(longest)) {
      expect(AnchorSchema.safeParse({ type: "element", [name]: `${value}a` }).success).toBe(false);
    }
  });

  it("truncates the text around a quote without splitting a surrogate pair", () => {
    const letters = "a".repeat(199);
    expect(AnchorSchema.parse({ before: `😀${letters}`, after: `${letters}😀` })).toMatchObject({ before: letters, after: letters });
    const fits = { before: `😀${"a".repeat(198)}`, after: `${"a".repeat(198)}😀` };
    expect(AnchorSchema.parse({ before: `x${fits.before}`, after: `${fits.after}x` })).toMatchObject(fits);
  });

  it("diffs files named like properties that every object inherits", () => {
    const files = { constructor: "One\nTwo\n", toString: "Three\n" };
    const changes = (from: Record<string, string>, to: Record<string, string>) =>
      computeTreeDiff(from, to).files.map(({ path, status, additions, deletions }) => `${path} ${status} +${additions} -${deletions}`);
    expect(changes({}, files)).toEqual(["constructor added +2 -0", "toString added +1 -0"]);
    expect(changes(files, {})).toEqual(["constructor deleted +0 -2", "toString deleted +0 -1"]);
    expect(changes(files, { ...files, constructor: "One\n" })).toEqual(["constructor modified +0 -1"]);
  });

  it("computes multi-file unified diffs and feedback markdown cleanly", () => {
    const diff = computeTreeDiff(
      { "index.md": "# Title\nOld line\n", "old.ts": "export const x = 1;\n" },
      { "index.md": "# Title\nNew line\nAdded\n", "new.ts": "export const y = 2;\n" }
    );
    expect(diff.additions).toBe(3);
    expect(diff.deletions).toBe(2);
    expect(diff.files.map((f) => `${f.path}:${f.status}`)).toEqual([
      "index.md:modified",
      "new.ts:added",
      "old.ts:deleted",
    ]);

    const md = formatFeedbackPrompt({
      artifactId: "art_1",
      slug: "rfc-01",
      title: "RFC 01",
      version: 2,
      studioUrl: "http://localhost:4173/a/rfc-01",
      summary: "Please polish",
      annotations: [
        {
          id: "ann_1",
          artifactId: "art_1",
          revisionId: "rev_2",
          authorType: "human",
          authorLabel: "You",
          status: "open",
          anchor: { type: "text", quote: "Old line" },
          body: "Tighten wording",
          replies: [
            {
              id: "rep_1",
              annotationId: "ann_1",
              authorType: "agent",
              authorLabel: "T3 Agent",
              body: "Will update now",
              createdAt: "2026-01-01T00:00:00Z",
            },
          ],
          createdAt: "2026-01-01T00:00:00Z",
          resolvedAt: null,
        },
      ],
      edits: { fromVersion: 1, toVersion: 2, diff },
    });
    expect(md).toContain("# Navuln Atelier Feedback — RFC 01");
    expect(md).toContain("> Old line");
    expect(md).toContain("Will update now");
    expect(md).toContain("## Direct Human Edits since v1 (+3 -2 in 3 files)");
    expect(md).toContain("+New line");
  });

  it("tells an agent the position of a comment only where no words do", () => {
    const place = { xPct: 40.4, yPct: 80.6 };
    const anchors: AnnotationAnchor[] = [
      { type: "element", selector: "main > img", ...place },
      { type: "element", selector: "main > p", quote: "Total", ...place },
      { type: "point", slideIndex: 1, quote: "Chart", ...place },
    ];
    const annotations = anchors.map((anchor, i): AnnotationThread => ({
      id: `ann_${i}`, artifactId: "a", revisionId: "r", authorType: "human", authorLabel: "You", status: "open", anchor, body: "Why?", replies: [], createdAt: "", resolvedAt: null,
    }));
    const prompt = formatFeedbackPrompt({ artifactId: "a", slug: "a", title: "A", version: 1, annotations });
    expect(prompt.match(/(?<=\*\* )\[.*\]/g)).toEqual(["[element · `main > img` · (40%, 81%)]", "[element · `main > p`]", "[point · slide 2 · (40%, 81%)]"]);
  });

  it("computes word-level inline diffs and pairs modified lines for Quip-style redlines", () => {
    const segs = diffInlineTokens(
      "Scored 700,125 EXP on seed 2.",
      "Scored 700,250 EXP on seed 2 (verified)."
    );
    expect(segs.some((s) => s.type === "del" && s.text.includes("125"))).toBe(true);
    expect(segs.some((s) => s.type === "add" && s.text.includes("250"))).toBe(true);
    expect(segs.some((s) => s.type === "add" && s.text.includes("verified"))).toBe(true);
    expect(segs.some((s) => s.type === "equal" && s.text.includes("Scored 700,"))).toBe(true);

    const paired = pairDiffLines(
      diffLines(
        "# Heading\nThe quick brown fox jumps.\nRemoved paragraph entirely.\n",
        "# Heading\nThe quick red fox leaps.\nBrand new summary section.\n"
      )
    );
    expect(paired[0]?.kind).toBe("context");
    expect(paired[1]?.kind).toBe("modified");
    if (paired[1]?.kind === "modified") {
      expect(paired[1].segments.some((s) => s.type === "del" && s.text === "brown")).toBe(true);
      expect(paired[1].segments.some((s) => s.type === "add" && s.text === "red")).toBe(true);
    }
    // Unrelated lines stay clean standalone del + add rather than noisy inline pairing
    expect(paired.some((r) => r.kind === "del" && r.content.includes("Removed paragraph"))).toBe(
      true
    );
    expect(paired.some((r) => r.kind === "add" && r.content.includes("Brand new summary"))).toBe(
      true
    );
  });
});
