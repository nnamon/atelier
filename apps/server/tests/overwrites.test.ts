import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { undoneBy } from "../src/db/overwrites.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

const REPORT = `# Report

The first part says what was measured, and how often.

The second part says what came out of it.

- [ ] Ask for the numbers of May
- [ ] Draw the chart

The last part says what to do next.
`;
const with_ = (text: string, from: string, to: string) => {
  expect(text).toContain(from);
  return text.replace(from, to);
};

/** An artifact that an agent wrote first, and what a person or an agent then makes of it. */
function report(files: Record<string, string> = { "index.md": REPORT }) {
  const dir = mkdtempSync(join(tmpdir(), "atelier-overwrites-"));
  const { app, repo, close } = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173" }));
  cleanups.push(() => (close(), rmSync(dir, { recursive: true, force: true })));
  const { id } = repo.createArtifact({ title: "R", kind: "markdown", files, visibility: "private", authorType: "agent", authorLabel: "Agent" });
  const write = async (authorType: "human" | "agent", content: string, more: Record<string, unknown> = {}) => {
    const body = JSON.stringify({ content, authorType, authorLabel: authorType, ...more });
    const res = await app.request(`/api/artifacts/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body });
    return { status: res.status, error: ((await res.json()) as { error?: string }).error ?? "" };
  };
  return { person: (content: string, more?: Record<string, unknown>) => write("human", content, more), agent: (content: string, more?: Record<string, unknown>) => write("agent", content, more), files: () => repo.getArtifact(id)!.files };
}

describe("an agent that writes a whole file from an old copy", () => {
  const changes: Array<[string, string, string, string]> = [
    ["a new paragraph", "\n- [ ] Ask", "\nNobody measured on Sundays.\n\n- [ ] Ask", '"Nobody measured on Sundays."'],
    ["a new item", "- [ ] Draw the chart\n", "- [ ] Draw the chart\n- [ ] Tea\n", '"- [ ] Tea"'],
    ["a few words", "how often.", "how often, except on Sundays.", '"The first part says what was measured, and how often, except on Sundays."'],
    ["a ticked box", "- [ ] Draw", "- [x] Draw", '"- [x] Draw the chart"'],
    ["one number", "numbers of May", "numbers of June", '"- [ ] Ask for the numbers of June"'],
    ["a removed sentence", "The second part says what came out of it.\n\n", "", 'the removal of "The second part says what came out of it."'],
  ];
  for (const [what, from, to, message] of changes) {
    it(`can't undo ${what} by accident`, async () => {
      const { person, agent, files } = report();
      const latest = with_(REPORT, from, to);
      expect((await person(latest)).status).toBe(200);
      const stale = with_(REPORT, "# Report", "# Final report");
      const refused = await agent(stale);
      expect(refused.status).toBe(409);
      expect(refused.error).toStartWith(`Update would overwrite recent human edits: ${message}. Read v2`);
      expect(files()["index.md"]).toBe(latest);
      // It can bring its copy up to date, or say that it knows.
      expect((await agent(with_(latest, "# Report", "# Final report"))).status).toBe(200);
      expect((await agent(stale, { ifVersion: 3 })).status).toBe(200);
    });
  }

  it("is refused if it drops a file that a person changed", async () => {
    const { person, agent } = report({ "index.md": REPORT, "notes.md": "Old notes\n", "other.md": "Nobody changed this.\n" });
    const files = { "notes.md": "Old notes\nKim brings cake on Mondays.\n" };
    await person(REPORT, { files });
    expect((await agent(REPORT, { replaceAll: true })).error).toContain('overwrite recent human edits: "Kim brings cake on Mondays.". Read v2');
    expect((await agent(REPORT, { replaceAll: true, files })).status).toBe(200);
  });

  it("can keep some changes and still undo others", async () => {
    const { person, agent } = report();
    const first = with_(REPORT, "next.\n", "next.\n\nCall the lab first.\n");
    await person(first);
    const second = with_(first, "the chart", "the chart in blue");
    await person(second);
    expect((await agent(with_(first, "# Report", "# Results"))).error).toContain('overwrite recent human edits: "- [ ] Draw the chart in blue". Read v3');
    expect((await agent(with_(REPORT, "the chart", "the chart in blue"))).error).toContain('overwrite recent human edits: "Call the lab first.". Read v3');
    expect((await agent(with_(second, "# Report", "# Results"))).status).toBe(200);
  });

  it("can remove what people wrote before its own latest version", async () => {
    const { person, agent } = report();
    const edited = with_(REPORT, "next.\n", "next.\n\nCall the lab first.\n");
    await person(edited);
    expect((await agent(with_(REPORT, "# Report", "# Results"))).status).toBe(409);
    expect((await agent(with_(edited, "# Report", "# Results"))).status).toBe(200);
    expect((await agent(with_(REPORT, "# Report", "# Results"))).status).toBe(200);
    // Later changes still count.
    await person(with_(REPORT, "how often.", "how often, except on Sundays."));
    expect((await agent(REPORT)).error).toContain("except on Sundays");
  });
});

it("a rewrite in other words is not mistaken for an old copy", async () => {
  const { person, agent } = report();
  await person(with_(REPORT, "how often.", "how often, but nobody was there on Sundays to do it."));
  const polished = with_(REPORT, "says what was measured, and how often.", "lists each measurement. Sundays are missing.");
  expect((await agent(polished)).status).toBe(200);
});

it("what a person wrote first can be rewritten by an agent that has only that", async () => {
  const { person, agent } = report();
  expect((await agent("# Something else\n")).status).toBe(200);
  expect((await person("# A person starts over\n")).status).toBe(200);
  expect((await agent("# A person starts over\n\nAnd an agent goes on.\n")).status).toBe(200);
});

it("checks a large file with many changes quickly", () => {
  const rows = Array.from({ length: 15_000 }, (_, i) => `Row ${i} has some words, and the number ${i * 7} at its end.`);
  const files = () => ({ "index.md": rows.join("\n") });
  const before = files();
  for (let i = 0; i < 20; i++) rows[i * 700] += ` Checked by a person in round ${i}.`;
  const lastButOne = files();
  rows[14_000] += " Checked once more by another person.";
  const start = performance.now();
  expect(undoneBy(files(), files(), before)).toEqual([]);
  expect(undoneBy(lastButOne, files(), before)).toHaveLength(1);
  expect(performance.now() - start).toBeLessThan(1000);
});

it("handles files named like properties that every object inherits", () => {
  const notes = { constructor: "The first line.\nThe second line, which a person added.\n" };
  expect(undoneBy({ a: "text" }, { a: "text", ...notes }, { a: "text" })).toEqual(['"The first line. The second line, which a person added."']);
  expect(undoneBy({ a: "text", ...notes }, { a: "text", ...notes }, { a: "text" })).toEqual([]);
});
