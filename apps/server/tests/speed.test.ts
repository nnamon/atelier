import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { undoneBy } from "../src/db/overwrites.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

/** Takes a few milliseconds, or many seconds if the time grows with the square of the length. */
const LENGTH = 200_000;
const MAX_MS = 1_000;

it("texts with things that are never closed don't hold up the server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atelier-speed-"));
  const { app, close } = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173" }));
  cleanups.push(() => (close(), rmSync(dir, { recursive: true, force: true })));

  const slow: string[] = [];
  for (const part of ["<a ", "<!-- ", "<script>", "<script ", "<head ", "<link ", '"\\"', "url(", "![", "[[ab#", "**a ", "| -", "\r"]) {
    const content = `x${part.repeat(LENGTH / part.length)}y`;
    for (const files of [{ "index.md": content }, { "index.html": content }, { "index.html": '<link rel="stylesheet" href="a.css"><script src="b.js"></script>', "a.css": content, "b.js": content }]) {
      const start = performance.now();
      const body = JSON.stringify({ title: "Broken", files, visibility: "unlisted", authorType: "agent", authorLabel: "Agent" });
      const res = await app.request("/api/artifacts", { method: "POST", headers: { "content-type": "application/json" }, body });
      const { artifact } = (await res.json()) as { artifact: { slug: string } };
      expect((await app.request(`/api/public/artifacts/${artifact.slug}/sandbox`)).status).toBe(200);
      const ms = performance.now() - start;
      if (ms > MAX_MS) slow.push(`${JSON.stringify(part)} in ${Object.keys(files)}: ${Math.round(ms)} ms`);
    }
  }
  expect(slow).toEqual([]);
});

it("looking for what an agent would undo is quick, also when a person has rewritten all of a large file", () => {
  // More changed characters than the check allows, and fewer.
  for (const [length, found] of [[20_000, 0], [5_000, 1]] as const) {
    const rows = (seed: string) => Array.from({ length }, (_, i) => `${seed}${i.toString(36)} ${seed}${(i * 7919).toString(36)} and more`);
    const files = (seed: string) => ({ "index.md": rows(seed).join("\n") });
    const [before, after, next] = [files("before"), files("after"), files("next")];
    const start = performance.now();
    expect(undoneBy(next, after, before)).toHaveLength(found);
    expect(performance.now() - start).toBeLessThan(MAX_MS / 2);
  }
});
