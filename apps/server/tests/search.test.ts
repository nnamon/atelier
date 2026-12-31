import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db/database.js";
import { AtelierRepository } from "../src/db/repository.js";
import { excerpt, indexedText } from "../src/db/search.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

/** An empty library that indexes long texts after a moment instead of a few seconds. */
function library() {
  const { setTimeout } = globalThis;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => setTimeout(run, ms / 100)) as never);
  const dir = mkdtempSync(join(tmpdir(), "atelier-search-"));
  const db = openDatabase(join(dir, "atelier.db"));
  const repo = new AtelierRepository(db, join(dir, "blobs"), 1024 * 1024);
  cleanups.push(() => {
    repo.searchIndex.stop();
    timers.mockRestore();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (title: string, files: Record<string, string>) =>
    repo.createArtifact({ title, files, visibility: "private", authorType: "agent", authorLabel: "Agent" });
  const find = (query: string) => repo.listArtifacts({ query }).map((a) => a.title);
  return { db, repo, add, find };
}

async function until(isTrue: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !isTrue(); i++) await Bun.sleep(5);
  expect(isTrue()).toBe(true);
}

describe("search finds", () => {
  it("what a page shows, however it is written down", () => {
    const { add, find } = library();
    add("Page", {
      "index.html": `<!-- a <b>hidden</b> remark --><p>Caf&#233; &amp; bar&mdash;the owner&rsquo;s choice</p>
        <script>const place = { name: "Lighthouse", note: 'It\\'s in Troms\\u00f8' }; render(\`<h2>Opening <b>hours</b></h2>\`);</script>
        <script type="application/json">{ "city": "Reykjavik" }</script><style>.tangerine { color: red }</style>`,
    });
    for (const seen of ["café", "bar", "owner's choice", "owner’s", "lighthouse", "it's", "TROMSØ", "opening hours", "reykjavik"]) {
      expect([seen, find(seen)]).toEqual([seen, ["Page"]]);
    }
    for (const unseen of ["hidden", "tangerine", "const", "mdash", "render"]) expect([unseen, find(unseen)]).toEqual([unseen, []]);
  });

  it("short words in the text, where a word starts", () => {
    const { add, find } = library();
    add("One", { "index.md": "Revenue in Q3 went up, says the AI. See plan B." });
    add("Two", { "index.md": "The main claim is made again and again." });
    add("Three", { "index.md": "温度は二十度です。" });
    expect(find("q3")).toEqual(["One"]);
    expect(find("Q3 revenue")).toEqual(["One"]);
    expect(find("ai")).toEqual(["One"]);
    expect(find("plan b")).toEqual(["One"]);
    expect(find("ma")).toEqual(["Two"]);
    // In a title anywhere, as before.
    expect(find("hr")).toEqual(["Three"]);
    for (const part of ["度", "二十", "温度", "度は二"]) expect([part, find(part)]).toEqual([part, ["Three"]]);
  });

  it("words anywhere in a very long text, and in the page before the data next to it", async () => {
    const sentence = (i: number) => `Line ${i} is about nothing in particular.\n`;
    const long = `${Array.from({ length: 20_000 }, (_, i) => sentence(i)).join("")}The last word is pomegranate, part X7.\n`;
    const files = { "a.csv": "1.5,2.5\n".repeat(200_000), "b.md": long, "index.html": "<p>The page itself</p>" };
    const body = indexedText(files, "index.html");
    expect(body.slice(0, 15)).toBe("The page itself");
    expect(body.length).toBeLessThan(450_000);
    expect(excerpt(body, ["pomegranate"])).toBe("…\u0001pomegranate\u0002,…");

    const { repo, add, find } = library();
    const { id } = add("Long", files);
    repo.searchIndex.start();
    await until(() => find("pomegranate").length === 1);
    expect(find("pomegranate X7 itself")).toEqual(["Long"]);
    repo.trashArtifact(id);
    expect(repo.purgeArtifact(id)).toBe(true);
    expect(find("pomegranate")).toEqual([]);
  });

  it("everything again after an upgrade that changed the index", async () => {
    const { db, repo, add, find } = library();
    add("Old", { "index.md": "Written in Q3." });
    db.exec("UPDATE artifact_fts SET body = 'Written in Q3.'; PRAGMA user_version = 0");
    expect(find("written")).toEqual(["Old"]);
    expect(find("q3")).toEqual([]);
    repo.searchIndex.start();
    await until(() => find("q3").length === 1);
    expect(db.query("SELECT COUNT(*) AS n FROM index_queue").get()).toEqual({ n: 0 });
  });
});

describe("an excerpt", () => {
  const of = (text: string, ...terms: string[]) => excerpt(indexedText({ "a.md": text }, "a.md"), terms)?.replaceAll("\u0001", "[").replaceAll("\u0002", "]");

  it("comes from where most of the words are", () => {
    const text = `The heat is on. ${"Nothing to see here. ".repeat(30)}Then the heat exchanger failed\nat noon, and nobody noticed. ${"Again nothing. ".repeat(30)}`;
    expect(of(text, "heat", "exchanger", "failed")).toBe(
      "…here. Nothing to see here. Then the [heat] [exchanger] [failed] at noon, and nobody noticed. Again nothing. Again nothing. Again nothing. Again nothing. Again…"
    );
    expect(of("Short.", "short")).toBe("[Short].");
  });

  it("reads like the page, not like its Markdown", () => {
    const text = "## The plan\n\n**Run** `make 2**3` in __init__\n\n| Step | Who |\n|---|:--|\n| **First** | Ada |\n\n```sh\nls | wc\n```";
    expect(of(text, "plan")).toBe("The [plan] Run make 2**3 in __init__ Step | Who First | Ada sh ls | wc");
  });

  it("marks what was found, and a short word only where one starts", () => {
    expect(of("Said the AI in the main hall, AI again.", "ai")).toBe("Said the [AI] in the main hall, [AI] again.");
    expect(of("Tests testing test", "test", "testing")).toBe("[Test]s [testing] [test]");
    expect(of("Nothing here", "absent")).toBeUndefined();
  });

  it("never has half an emoji", () => {
    const text = `${"🦊".repeat(100)}word${"🦉".repeat(100)}`;
    expect(of(text, "word")).toMatch(/^…(🦊)+\[word\](🦉)+…$/u);
  });
});
