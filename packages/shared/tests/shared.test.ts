import { describe, expect, it } from "bun:test";
import {
  SlugSchema,
  computeTreeDiff,
  formatFeedbackPrompt,
  normalizeFilePath,
} from "../src/index.js";

describe("@atelier/shared", () => {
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
      diff,
    });
    expect(md).toContain("# Navuln Atelier Feedback — RFC 01");
    expect(md).toContain("> Old line");
    expect(md).toContain("Will update now");
    expect(md).toContain("+New line");
  });
});
