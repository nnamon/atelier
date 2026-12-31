import { expect, test } from "bun:test";
import type { RevisionSummary } from "@atelier/shared";
import { markdownReference, uniqueFilename } from "../src/lib/fileDrop.js";
import { byName } from "../src/lib/format.js";
import { patience } from "../src/lib/pacedText.js";
import { groupRevisions } from "../src/lib/revisions.js";

test("groupRevisions folds one author's autosaves and splits on author change or a long pause", () => {
  const rev = (version: number, authorLabel: string, minute: number) =>
    ({ version, authorLabel, authorType: "human", createdAt: new Date(minute * 60_000).toISOString() }) as RevisionSummary;
  const groups = groupRevisions([
    rev(6, "Ada", 60),
    rev(5, "Ada", 55),
    rev(4, "Ada", 20),
    rev(3, "Lin", 19),
    rev(2, "Ada", 18),
    rev(1, "Ada", 17),
  ]);
  expect(groups.map((g) => g.map((r) => r.version))).toEqual([[6, 5], [4], [3], [2, 1]]);
  expect(groupRevisions([])).toEqual([]);
});

test("byName takes numbers for what they are", () => {
  const files = ["p10.png", "b.png", "p2.png", "Intro.mp3", "ä.png"].map((path) => ({ path }));
  expect(byName(files, (file) => file.path).map((file) => file.path)).toEqual(["ä.png", "b.png", "Intro.mp3", "p2.png", "p10.png"]);
  expect(files[0]!.path).toBe("p10.png");
});

test("showing a large text again leaves time for the typing", () => {
  expect(patience(5)).toEqual({ pause: 0, most: 0 });
  for (const cost of [30, 200, 640, 3_000]) {
    const { pause, most } = patience(cost);
    expect(pause).toBeWithin(100, 501);
    expect(cost / most).toBeLessThanOrEqual(0.25);
  }
});

test("uniqueFilename never overwrites an existing asset", () => {
  const taken = new Set(["image.png", "image-2.png", "LICENSE"]);
  expect(uniqueFilename("image.png", taken)).toBe("image-3.png");
  expect(uniqueFilename("LICENSE", taken)).toBe("LICENSE-2");
  expect(uniqueFilename("new.png", taken)).toBe("new.png");
});

test("markdownReference escapes characters that would end the link early", () => {
  expect(markdownReference("my shot (1).png", "image/png")).toBe("![my shot (1).png](my%20shot%20%281%29.png)");
  expect(markdownReference("data.csv", "text/csv")).toBe("[data.csv](data.csv)");
});

test("SandboxView iframe allows popups to escape opaque sandbox without allowing same-origin", async () => {
  const source = await Bun.file(new URL("../src/components/SandboxView.tsx", import.meta.url)).text();
  const match = source.match(/<iframe[\s\S]*?sandbox="([^"]+)"/);
  expect(match).not.toBeNull();
  const tokens = match![1].split(/\s+/);
  expect(tokens).toContain("allow-scripts");
  expect(tokens).toContain("allow-popups");
  expect(tokens).toContain("allow-popups-to-escape-sandbox");
  expect(tokens).not.toContain("allow-same-origin");
  expect(tokens).not.toContain("allow-top-navigation");
  expect(tokens).not.toContain("allow-top-navigation-by-user-activation");
});
