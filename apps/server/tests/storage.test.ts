import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { dropUnusedBlobs, syncBlobs } from "../src/db/blobs.js";
import { openDatabase } from "../src/db/database.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

function context() {
  const dir = mkdtempSync(join(tmpdir(), "atelier-storage-"));
  const config = loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir });
  const ctx = createAtelierApp(config);
  const db = openDatabase(config.dbPath);
  cleanups.push(() => {
    db.close();
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const make = (title: string, content: string) =>
    ctx.repo.createArtifact({ title, kind: "markdown", content, visibility: "private", authorType: "agent", authorLabel: "Agent" } as any).id;
  const texts = () => db.query<{ content: string }, []>("SELECT content FROM blobs ORDER BY content").all().map((b) => b.content);
  const uploads = () => readdirSync(config.blobsDir).sort();
  return { ...ctx, blobsDir: config.blobsDir, db, make, texts, uploads };
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe("clean-up", () => {
  it("deletes the texts of what was deleted for good, unless another version has them too", () => {
    const { repo, make, texts } = context();
    const gone = make("Gone", "only here");
    repo.updateArtifact(gone, { content: "in both", authorType: "agent", authorLabel: "Agent" } as any);
    make("Stays", "in both");
    repo.trashArtifact(gone);
    repo.cleanUp();
    expect(texts()).toEqual(["in both", "only here"]);
    repo.purgeArtifact(gone);
    repo.cleanUp();
    expect(texts()).toEqual(["in both"]);
  });

  it("deletes uploads a week after the last one that needed them was gone", () => {
    const { repo, db, blobsDir, make, uploads } = context();
    const id = make("Page", "text");
    repo.projects.create({ name: "Birds" });
    const kept = repo.uploadAsset(id, "a.png", "image/png", bytes("kept"))!;
    const removed = repo.uploadAsset(id, "b.png", "image/png", bytes("removed"))!;
    repo.projects.putFile("birds", "c.csv", bytes("shared"), "Agent");
    writeFileSync(join(blobsDir, "notes.txt"), "not from Atelier");
    writeFileSync(join(blobsDir, `${kept.sha256}.0123abcd.tmp`), "half");
    const all = uploads();
    const now = Date.now();
    const cleanUpAfter = (days: number) => dropUnusedBlobs(db, blobsDir, now + days * DAY_MS);

    cleanUpAfter(0);
    repo.deleteAsset(removed.id);
    cleanUpAfter(1);
    cleanUpAfter(7.5);
    expect(uploads()).toEqual(all.filter((name) => !name.endsWith(".tmp")));
    // Needed again, and then no longer: another week.
    const again = repo.uploadAsset(id, "b.png", "image/png", bytes("removed"))!;
    cleanUpAfter(9);
    repo.deleteAsset(again.id);
    cleanUpAfter(10);
    cleanUpAfter(16);
    expect(uploads()).toContain(removed.sha256);
    cleanUpAfter(17.5);
    expect(uploads()).toEqual([kept.sha256, repo.projects.listFiles("birds")[0]!.sha256, "notes.txt"].sort());
  });

  it("runs while the server does, not only when it starts", () => {
    const { repo, events, db, make } = context();
    const [old, recent] = [make("Old", "a"), make("Recent", "b")];
    for (const id of [old, recent]) repo.trashArtifact(id);
    db.query("UPDATE artifacts SET deleted_at = ? WHERE id = ?").run(daysAgo(31), old);
    const kept = make("Kept", "c");
    for (const createdAt of [daysAgo(91), daysAgo(1)]) {
      events.publish(kept, { type: "comment_created", authorType: "human", authorLabel: "Ada" } as any);
      db.query("UPDATE events SET created_at = ? WHERE seq = (SELECT MAX(seq) FROM events)").run(createdAt);
    }
    repo.cleanUp();
    events.cleanUp();
    expect(repo.listArtifacts({ trashed: true }).map((a) => a.title)).toEqual(["Recent"]);
    expect(db.query("SELECT COUNT(*) AS n FROM events WHERE artifact_id = ?").get(kept)).toEqual({ n: 1 });
  });
});

describe("uploads", () => {
  it("replace a file that a power cut left empty", async () => {
    const { repo, blobsDir, make } = context();
    const id = make("Page", "text");
    const { sha256 } = repo.uploadAsset(id, "a.png", "image/png", bytes("picture"))!;
    writeFileSync(join(blobsDir, sha256), "");
    repo.uploadAsset(id, "a.png", "image/png", bytes("picture"));
    expect(readFileSync(join(blobsDir, sha256), "utf8")).toBe("picture");
    await syncBlobs(blobsDir);
  });

  it("are stored even if an earlier blob is read-only or already deleted", async () => {
    const { repo, blobsDir, make } = context();
    const id = make("Page", "text");
    const upload = (text: string) => join(blobsDir, repo.uploadAsset(id, `${text}.txt`, "text/plain", bytes(text))!.sha256);
    chmodSync(upload("read-only"), 0o444);
    await syncBlobs(blobsDir);
    rmSync(upload("deleted"));
    await syncBlobs(blobsDir);
    const last = upload("last");
    await syncBlobs(blobsDir);
    expect(readFileSync(last, "utf8")).toBe("last");
  });

  it("leave no temporary file if they can't be stored", () => {
    const { repo, blobsDir, make, uploads } = context();
    const id = make("Page", "text");
    const { sha256 } = repo.uploadAsset(id, "a.txt", "text/plain", bytes("in the way"))!;
    rmSync(join(blobsDir, sha256));
    mkdirSync(join(blobsDir, sha256, "folder"), { recursive: true });
    expect(() => repo.uploadAsset(id, "a.txt", "text/plain", bytes("in the way"))).toThrow();
    expect(uploads()).toEqual([sha256]);
  });
});
