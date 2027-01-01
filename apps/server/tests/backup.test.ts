import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import * as Y from "yjs";
import { ATELIER_VERSION } from "@atelier/shared";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import { diskSpace } from "../src/backup/disk.js";
import { backupBeforeUpgrade } from "../src/backup/scheduler.js";
import {
  copyDatabase,
  createSnapshot,
  pruneSnapshots,
  readSnapshots,
  restoreSnapshot,
  snapshotsToKeep,
  verifySnapshot,
  type SnapshotManifest,
} from "../src/backup/store.js";
import type { WsClient } from "../src/collab/rooms.js";
import { loadConfig, type AtelierConfig } from "../src/config.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function setup(env: Record<string, string> = {}): { config: AtelierConfig; backups: string } {
  const root = mkdtempSync(join(tmpdir(), "atelier-backup-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data");
  const backups = join(root, "backups");
  mkdirSync(backups);
  return {
    backups,
    config: loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: data, ATELIER_BACKUP_DIR: backups, ...env }),
  };
}

function open(config: AtelierConfig): AtelierAppContext & { closed?: boolean } {
  const ctx: AtelierAppContext & { closed?: boolean } = createAtelierApp(config);
  const close = ctx.close;
  ctx.close = () => {
    if (!ctx.closed) close();
    ctx.closed = true;
  };
  cleanups.push(() => ctx.close());
  return ctx;
}

const make = (ctx: AtelierAppContext, title: string, content = `# ${title}`) =>
  ctx.repo.createArtifact({
    title,
    kind: "markdown",
    content,
    visibility: "private",
    authorType: "agent",
    authorLabel: "Agent",
  } as any);

/**
 * The data folder as a stopped server leaves it. Bun holds a closed database open until its cached
 * statements are collected, which only a real server's exit does at once, so work on a copy.
 */
function stopped(config: AtelierConfig): AtelierConfig {
  const dataDir = `${config.dataDir}-stopped`;
  cpSync(config.dataDir, dataDir, { recursive: true });
  return { ...config, dataDir, dbPath: join(dataDir, "atelier.db"), blobsDir: join(dataDir, "blobs") };
}

const titles = (ctx: AtelierAppContext) => ctx.repo.listArtifacts({}).map((a) => a.title).sort();
const snap = (config: AtelierConfig, now?: string) =>
  createSnapshot(config, config.backupDir!, {
    kind: "scheduled",
    version: ATELIER_VERSION,
    now: now ? new Date(now) : undefined,
  });

/** Joins an artifact as a browser tab would and returns a function that types at the top of the entry file. */
function typist(ctx: AtelierAppContext, artifactId: string): (text: string) => void {
  const doc = new Y.Doc();
  let epoch = "";
  const client: WsClient = {
    id: "tab",
    artifactId,
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.type !== "init") return;
      epoch = msg.roomEpoch;
      Y.applyUpdate(doc, Buffer.from(msg.yjsStateBase64, "base64"), "server");
    },
  };
  expect(ctx.collab.join(client)).toBe(true);
  return (text) => {
    const before = Y.encodeStateVector(doc);
    [...doc.getMap<Y.Text>("files").values()][0]!.insert(0, text);
    const updateBase64 = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64");
    ctx.collab.handleClientMessage(client, JSON.stringify({ type: "yjs_update", roomEpoch: epoch, updateBase64 }));
  };
}

describe("live edits", () => {
  it("saves pending edits when the server shuts down", () => {
    const { config } = setup({ ATELIER_BACKUP_DIR: "" });
    const ctx = open(config);
    const a = make(ctx, "Notes");
    typist(ctx, a.id)("typed just before the restart ");
    ctx.close();
    const file = Object.values(open(config).repo.getArtifact(a.id)!.files)[0];
    expect(file).toBe("typed just before the restart # Notes");
  });

  it("saves about every 15 seconds while someone types without a pause", async () => {
    const ctx = open(setup({ ATELIER_BACKUP_DIR: "" }).config);
    const a = make(ctx, "Notes");
    const type = typist(ctx, a.id);
    const start = Date.now();
    let savedAfter = 0;
    while (!savedAfter && Date.now() - start < 18_000) {
      type("x");
      await Bun.sleep(250);
      if (ctx.repo.getArtifact(a.id)!.latestVersion > 1) savedAfter = Date.now() - start;
    }
    expect(savedAfter).toBeGreaterThan(14_000);
    expect(savedAfter).toBeLessThan(16_500);
  }, 25_000);

  it("keeps edits pending when a save fails", () => {
    const ctx = open(setup({ ATELIER_BACKUP_DIR: "" }).config);
    const a = make(ctx, "Notes");
    typist(ctx, a.id)("kept ");
    const update = ctx.repo.updateArtifact.bind(ctx.repo);
    ctx.repo.updateArtifact = () => {
      throw new Error("disk full");
    };
    expect(() => ctx.collab.flushHumanCheckpoint(a.id)).toThrow("disk full");
    ctx.repo.updateArtifact = update;
    expect(ctx.collab.flushHumanCheckpoint(a.id)).toBe(true);
    expect(Object.values(ctx.repo.getArtifact(a.id)!.files)[0]).toBe("kept # Notes");
  });
});

describe("snapshots", () => {
  it("restores artifacts and uploads, and keeps the replaced database", () => {
    const { config: live, backups } = setup();
    let ctx = open(live);
    const a = make(ctx, "First");
    const asset = ctx.repo.uploadAsset(a.id, "pic.png", "image/png", new Uint8Array([1, 2, 3, 4]));
    const taken = snap(live)!;
    expect(taken).toMatchObject({ artifacts: 1, missing: [] });
    expect(taken.blobs).toHaveLength(1);
    const second = make(ctx, "Second");
    const { sha256: newer } = ctx.repo.uploadAsset(second.id, "new.png", "image/png", new Uint8Array([5]))!;
    ctx.close();
    const config = stopped(live);
    rmSync(join(config.blobsDir, taken.blobs[0]!.sha256));

    const { replacedDir } = restoreSnapshot(config, backups, "latest");
    expect(readdirSync(join(replacedDir!, "blobs"))).toContain(newer);
    ctx = open(config);
    expect(titles(ctx)).toEqual(["First"]);
    expect([...ctx.repo.getAssetBytesList(a.id)[0]!.bytes]).toEqual([1, 2, 3, 4]);
    expect(asset).toBeTruthy();
    const old = new Database(join(replacedDir!, "atelier.db"));
    expect(old.query("SELECT title FROM artifacts ORDER BY title").all()).toEqual([
      { title: "First" },
      { title: "Second" },
    ]);
    old.close();
  });

  it("restores over a corrupt database and into an empty folder", () => {
    const { config: live, backups } = setup();
    const ctx = open(live);
    make(ctx, "Only");
    snap(live);
    ctx.close();
    let config = stopped(live);
    writeFileSync(config.dbPath, "not a database at all".repeat(500));
    restoreSnapshot(config, backups, "latest");
    expect(titles(open(config))).toEqual(["Only"]);
    config = stopped(config);
    rmSync(config.dataDir, { recursive: true });
    expect(restoreSnapshot(config, backups, "latest").replacedDir).toBeNull();
    expect(titles(open(config))).toEqual(["Only"]);
  });

  it("refuses to restore while the server is running", () => {
    const { config, backups } = setup();
    const ctx = open(config);
    make(ctx, "Live");
    // In processes of their own, as in real use.
    const backup = (...args: string[]) =>
      Bun.spawnSync({
        cmd: [process.execPath, "run", join(import.meta.dir, "../src/backup/cli.ts"), ...args],
        env: { ...process.env, ATELIER_DATA_DIR: config.dataDir, ATELIER_BACKUP_DIR: backups },
        stderr: "pipe",
      });
    expect(backup("create").exitCode).toBe(0);
    make(ctx, "Newer");
    const run = backup("restore", "latest");
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain("still running");
    expect(titles(ctx)).toEqual(["Live", "Newer"]);
  });

  it("does not open the database that Atelier is using, because file locks don't work everywhere", () => {
    const { config: made } = setup();
    const ctx = open(made);
    make(ctx, "One");
    ctx.close();
    const config = stopped(made);
    const live = new Database(config.dbPath);
    live.exec("PRAGMA locking_mode = EXCLUSIVE; UPDATE artifacts SET title = 'Two';");
    snap(config);
    restoreSnapshot({ ...config, dbPath: join(config.dataDir, "restored.db") }, config.backupDir!, "latest");
    live.close();
    expect(new Database(join(config.dataDir, "restored.db")).query("SELECT title FROM artifacts").all()).toEqual([{ title: "Two" }]);
  });

  it("copies the database as it was at one moment, however much is written meanwhile", async () => {
    const { config } = setup();
    mkdirSync(config.dataDir);
    const { dbPath } = config;
    const copy = join(config.dataDir, "copy.db");
    // What one account loses the other one gets, so the sum stays the same.
    const writer = Bun.spawn(
      [process.execPath, "-e", `
        const { Database } = require("bun:sqlite");
        const db = new Database(${JSON.stringify(dbPath)}, { create: true });
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA wal_autocheckpoint = 2000; CREATE TABLE accounts (id INTEGER PRIMARY KEY, amount INTEGER, padding TEXT)");
        db.transaction(() => { for (let id = 0; id < 3000; id++) db.query("INSERT INTO accounts VALUES (?, 100, ?)").run(id, "x".repeat(3000)); })();
        console.log("ready");
        const add = db.query("UPDATE accounts SET amount = amount + ?, padding = ? WHERE id = ?");
        const some = (n) => Math.floor(Math.random() * n);
        for (;;) db.transaction(() => { for (const amount of [-1, 1]) add.run(amount * 7, "y".repeat(2500 + some(900)), some(3000)); })();`],
      { stdout: "pipe" }
    );
    cleanups.push(() => writer.kill("SIGKILL"));
    await writer.stdout.getReader().read();
    for (let i = 0; i < 12; i++) {
      copyDatabase(dbPath, copy);
      const db = new Database(copy);
      expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      expect(db.query("SELECT COUNT(*) AS n, SUM(amount) AS sum FROM accounts").get()).toEqual({ n: 3000, sum: 300_000 });
      db.close();
      await Bun.sleep(20);
    }
  }, 30_000);

  it("skips a snapshot when nothing changed, except before an upgrade", () => {
    const { config, backups } = setup();
    const ctx = open(config);
    make(ctx, "One");
    expect(snap(config)).not.toBeNull();
    expect(snap(config)).toBeNull();
    expect(createSnapshot(config, backups, { kind: "upgrade", version: "9.9.9" })).not.toBeNull();
    make(ctx, "Two");
    expect(snap(config)).not.toBeNull();
    for (const s of readSnapshots(backups).snapshots) verifySnapshot(backups, s, config.dataDir);
  });

  it("does not count looking at an artifact as a change", () => {
    const { config } = setup();
    const ctx = open(config);
    const a = make(ctx, "One");
    expect(snap(config)).not.toBeNull();
    typist(ctx, a.id);
    expect(ctx.repo.collabDocs.read(a.id)).not.toBeNull();
    expect(snap(config)).toBeNull();
  });

  it("restores without the live documents, so an open tab can't bring back what the snapshot lacks", () => {
    const { config: live, backups } = setup();
    let ctx = open(live);
    const a = make(ctx, "Notes");
    typist(ctx, a.id);
    const { epoch } = ctx.repo.collabDocs.read(a.id)!;
    snap(live);
    ctx.close();
    const config = stopped(live);
    restoreSnapshot(config, backups, "latest");
    ctx = open(config);
    typist(ctx, a.id);
    expect(ctx.repo.collabDocs.read(a.id)!.epoch).not.toBe(epoch);
  });

  it("notices damaged databases and uploads", () => {
    const { config, backups } = setup();
    const ctx = open(config);
    const a = make(ctx, "One");
    ctx.repo.uploadAsset(a.id, "pic.png", "image/png", new Uint8Array([9, 9, 9]));
    const s = snap(config)!;
    const blob = join(backups, "blobs", s.blobs[0]!.sha256);
    writeFileSync(blob, new Uint8Array([9, 9, 8]));
    expect(() => verifySnapshot(backups, s, config.dataDir)).toThrow(`Backup blob ${blob} failed checksum verification (corrupt)`);
    rmSync(blob);
    expect(() => verifySnapshot(backups, s, config.dataDir)).toThrow("no such file");
    const text = join(backups, "blobs", `${s.texts![0]}.gz`);
    writeFileSync(blob, new Uint8Array([9, 9, 9]));
    verifySnapshot(backups, s, config.dataDir);
    writeFileSync(text, gzipSync("something else"));
    expect(() => verifySnapshot(backups, s, config.dataDir)).toThrow(`Backup blob ${text} failed checksum verification (corrupt)`);
    const db = join(backups, "snapshots", `${s.id}.slim.db.gz`);
    const bytes = readFileSync(db);
    bytes[bytes.length >> 1]! ^= 0xff;
    writeFileSync(db, bytes);
    expect(() => restoreSnapshot(config, backups, "latest")).toThrow("corrupt");
  });

  it("goes on when uploads are gone or damaged, and says which ones no backup has", () => {
    const { config: live, backups } = setup();
    let ctx = open(live);
    const a = make(ctx, "Notes");
    const upload = (name: string) => ctx.repo.uploadAsset(a.id, name, "image/png", new TextEncoder().encode(name))!.sha256;
    const [saved, savedToo] = [upload("saved.png"), upload("saved-too.png")];
    snap(live, "2026-06-01T10:05:00.000Z");
    const [gone, empty, good] = [upload("gone.png"), upload("empty.png"), upload("good.png")];
    for (const hash of [saved, gone]) rmSync(join(live.blobsDir, hash));
    for (const hash of [savedToo, empty]) writeFileSync(join(live.blobsDir, hash), "");

    const taken = snap(live, "2026-06-01T10:35:00.000Z")!;
    expect(taken.missing!.sort()).toEqual([`${a.slug}/empty.png`, `${a.slug}/gone.png`]);
    expect(taken.blobs.map((b) => b.sha256).sort()).toEqual([saved, savedToo, good].sort());
    expect(pruneSnapshots(backups)).toBe(1);
    verifySnapshot(backups, taken, live.dataDir);
    ctx.close();
    const config = stopped(live);
    restoreSnapshot(config, backups, "latest");
    ctx = open(config);
    const names = ctx.repo.getAssetBytesList(a.id).filter((f) => new TextDecoder().decode(f.bytes) === f.filename);
    expect(names.map((f) => f.filename).sort()).toEqual(["good.png", "saved-too.png", "saved.png"]);
  });

  it("stores the text of a version once, however many snapshots have it", () => {
    const { config: live, backups } = setup();
    let ctx = open(live);
    const a = make(ctx, "Notes");
    const long = "A sentence that stands in every version. ".repeat(2000);
    ctx.repo.updateArtifact(a.id, { content: long, authorType: "agent", authorLabel: "Agent" } as any);
    const first = snap(live, "2026-06-01T10:05:00.000Z")!;
    expect(first.texts).toHaveLength(2);
    make(ctx, "Other");
    const second = snap(live, "2026-06-01T11:05:00.000Z")!;
    expect(second.texts).toHaveLength(3);
    expect(second.texts).toContain(first.texts![0]!);
    expect(readdirSync(join(backups, "blobs"))).toHaveLength(3);
    const packed = readFileSync(join(backups, "snapshots", `${second.id}.slim.db.gz`));
    expect(gunzipSync(packed).includes("stands in every version")).toBe(false);

    ctx.close();
    const config = stopped(live);
    restoreSnapshot(config, backups, first.id);
    ctx = open(config);
    expect(titles(ctx)).toEqual(["Notes"]);
    expect(Object.values(ctx.repo.getArtifact(a.id, 1)!.files)).toEqual(["# Notes"]);
    expect(Object.values(ctx.repo.getArtifact(a.id, 2)!.files)).toEqual([long]);
  });

  it("can search what it restored, although snapshots leave the index out", () => {
    const { config: live, backups } = setup();
    let ctx = open(live);
    make(ctx, "Waders", "One of them is the turnstone.");
    snap(live);
    ctx.close();
    const config = stopped(live);
    restoreSnapshot(config, backups, "latest");
    ctx = open(config);
    expect(ctx.repo.listArtifacts({ query: "turnstone" })).toHaveLength(1);
  });

  it("keeps texts that are no proper Unicode as they are", () => {
    const { config: live, backups } = setup();
    const ctx = open(live);
    const odd = ["half a pair \ud800", "with a \u0000 in it", "\ufeffmarked", "", "naïve 😀"];
    const ids = odd.map((content) => make(ctx, "Odd", content).id);
    const textOf = (id: string, { repo }: AtelierAppContext) => Object.values(repo.getArtifact(id)!.files)[0];
    const before = ids.map((id) => textOf(id, ctx));
    expect(before[0]).toBe("half a pair \ufffd");
    snap(live);
    ctx.close();
    const config = stopped(live);
    restoreSnapshot(config, backups, "latest");
    const restored = open(config);
    expect(ids.map((id) => textOf(id, restored))).toEqual(before);
  });

  it("restores a snapshot of 0.7.0, which has the texts in its database", () => {
    const { config: live, backups } = setup();
    const ctx = open(live);
    make(ctx, "Old");
    snap(live);
    ctx.close();
    const [{ texts: _, ...manifest }] = readSnapshots(backups).snapshots as [SnapshotManifest];
    const config = stopped(live);
    const db = new Database(config.dbPath);
    db.exec("PRAGMA journal_mode = DELETE");
    db.close();
    const raw = readFileSync(config.dbPath);
    const packed = gzipSync(raw);
    const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    rmSync(join(backups, "blobs"), { recursive: true });
    rmSync(join(backups, "snapshots", `${manifest.id}.slim.db.gz`));
    writeFileSync(join(backups, "snapshots", `${manifest.id}.db.gz`), packed);
    writeFileSync(
      join(backups, "snapshots", `${manifest.id}.json`),
      JSON.stringify({ ...manifest, sha256: hash(packed), contentHash: hash(raw.subarray(100)) })
    );
    restoreSnapshot(config, backups, "latest");
    const restored = open(config);
    expect(restored.repo.listArtifacts({}).map((a) => Object.values(restored.repo.getArtifact(a.id)!.files))).toEqual([["# Old"]]);
  });

  it("removes the copy of the database that an interrupted run left behind", () => {
    const { config } = setup();
    make(open(config), "One");
    const left = join(config.dataDir, "atelier.db..tmp-0123456789ab");
    const recent = join(config.dataDir, ".tmp-ba9876543210");
    for (const path of [left, recent]) writeFileSync(path, "x");
    const longAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(left, longAgo, longAgo);
    snap(config);
    expect([existsSync(left), existsSync(recent)]).toEqual([false, true]);
  });

  it("knows how much room there is on a disk", () => {
    const { bavail, bsize } = statfsSync(tmpdir());
    const { freeBytes } = diskSpace(tmpdir())!;
    expect(freeBytes / (bavail * bsize)).toBeCloseTo(1, 1);
    expect(diskSpace("/no/such/folder")).toBeNull();
  });

  it("reports a missing backup folder instead of creating it", () => {
    const { config, backups } = setup();
    make(open(config), "One");
    rmSync(backups, { recursive: true });
    expect(() => snap(config)).toThrow("Backup folder not found");
    expect(existsSync(backups)).toBe(false);
  });
});

it("restore.sh passes on the data directory and database path of the container", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atelier-restore-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  // A stub for `docker` that logs its arguments and answers `docker inspect`.
  const docker = `#!/bin/sh
printf '<%s>' "$@" >> "$LOG"; echo >> "$LOG"
case "$*" in
  *Config.Image*) echo atelier:test ;;
  *Config.Env*) printf '%s\\n' "$CONTAINER_ENV" ;;
esac
`;
  writeFileSync(join(dir, "docker"), docker, { mode: 0o755 });
  const argumentsFor = async (...settings: string[]) => {
    const log = join(dir, String(settings.length));
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, LOG: log, CONTAINER_ENV: settings.join("\n"), ATELIER_CONTAINER: "test" };
    const script = Bun.spawn([join(import.meta.dir, "../../../scripts/restore.sh"), "some-id"], { env, stdout: "ignore", stderr: "inherit" });
    expect(await script.exited).toBe(0);
    return /^<run><--rm><--volumes-from><test>(.*)<atelier:test><bun><run><apps\/server\/src\/backup\/cli.ts><restore><some-id>$/m.exec(readFileSync(log, "utf8"))![1];
  };
  expect(await argumentsFor("PATH=/bin", "ATELIER_BACKUP_DIR=/backups")).toBe("<-e><ATELIER_BACKUP_DIR=/backups>");
  expect(await argumentsFor("ATELIER_BACKUP_DIR=/backups", "ATELIER_DATA_DIR=/my data", "ATELIER_DB_PATH=/db/atelier.db")).toBe(
    "<-e><ATELIER_BACKUP_DIR=/backups><-e><ATELIER_DATA_DIR=/my data><-e><ATELIER_DB_PATH=/db/atelier.db>"
  );
});

describe("retention", () => {
  const at = (iso: string, kind: SnapshotManifest["kind"] = "scheduled") =>
    ({ id: iso.replace(/[-:.]/g, ""), createdAt: iso, kind, blobs: [] }) as unknown as SnapshotManifest;

  it("keeps 24 hourly, 14 daily, 8 weekly and 3 upgrade snapshots", () => {
    const end = Date.parse("2026-06-30T23:30:00.000Z");
    const hourly = Array.from({ length: 24 * 120 }, (_, i) => at(new Date(end - i * 3_600_000).toISOString()));
    const upgrades = [1, 2, 3, 4].map((m) => at(`2025-0${m}-01T00:00:00.000Z`, "upgrade"));
    const kept = [...snapshotsToKeep([...upgrades, ...hourly])].sort().reverse();
    const day = (id: string) => id.slice(0, 8);
    expect(kept.filter((id) => day(id) === "20260630")).toHaveLength(24);
    // 14 days including today, then the last snapshot of each earlier week (Sundays), 8 weeks in all.
    expect(kept.filter((id) => day(id) < "20260630").map(day)).toEqual([
      ...Array.from({ length: 13 }, (_, i) => `202606${29 - i}`),
      "20260614", "20260607", "20260531", "20260524", "20260517",
      "20250401", "20250301", "20250201",
    ]);
  });

  it("keeps the last 5 made by hand, also when the next one comes within the hour", () => {
    const { config, backups } = setup();
    const ctx = open(config);
    make(ctx, "One");
    const take = (kind: SnapshotManifest["kind"], minute: number) => {
      const now = new Date(Date.UTC(2026, 5, 1, 10, minute));
      const made = createSnapshot(config, backups, { kind, version: ATELIER_VERSION, now });
      pruneSnapshots(backups);
      return made?.id;
    };
    take("scheduled", 0);
    // It equals the hourly one, which will not be kept.
    const byHand = take("manual", 1)!;
    expect(take("manual", 2)).toBeUndefined();
    make(ctx, "Two");
    const hourly = take("scheduled", 3)!;
    const kept = () => readSnapshots(backups).snapshots.map((s) => s.id);
    expect(kept()).toEqual([hourly, byHand]);
    const more = [4, 5, 6, 7, 8].map((minute) => {
      make(ctx, `Another ${minute}`);
      return take("manual", minute)!;
    });
    expect(kept()).toEqual(more.reverse());
  });

  it("deletes uploads only once no kept snapshot needs them", () => {
    const { config, backups } = setup();
    const ctx = open(config);
    const a = make(ctx, "One");
    const shared = ctx.repo.uploadAsset(a.id, "shared.png", "image/png", new Uint8Array([1]))!;
    const gone = ctx.repo.uploadAsset(a.id, "gone.png", "image/png", new Uint8Array([2]))!;
    const first = snap(config, "2026-06-01T10:05:00.000Z")!;
    expect(first.blobs).toHaveLength(2);
    ctx.repo.deleteAsset(gone.id);
    const second = snap(config, "2026-06-01T10:10:00.000Z")!;
    expect(shared.id).toBeTruthy();
    expect(pruneSnapshots(backups)).toBe(1);
    expect(readdirSync(join(backups, "blobs")).sort()).toEqual([second.blobs[0]!.sha256, `${second.texts![0]}.gz`].sort());
    expect(readSnapshots(backups).snapshots.map((s) => s.id)).toEqual([second.id]);
  });
});

describe("the server", () => {
  const call = async (ctx: AtelierAppContext, method: string) => {
    const res = await ctx.app.request("/api/backups", { method });
    return { status: res.status, body: (await res.json()) as any };
  };

  it("leaves backups off unless a folder is set", async () => {
    const ctx = open(setup({ ATELIER_BACKUP_DIR: "" }).config);
    expect(await call(ctx, "GET")).toEqual({ status: 200, body: { enabled: false } });
    expect((await call(ctx, "POST")).status).toBe(400);
  });

  it("backs up on request, including edits not saved yet", async () => {
    const { config, backups } = setup();
    const ctx = open(config);
    const a = make(ctx, "Notes");
    typist(ctx, a.id)("live ");
    expect((await call(ctx, "POST")).body).toMatchObject({ enabled: true, error: null, snapshots: 1, running: false });
    ctx.close();
    const after = stopped(config);
    restoreSnapshot(after, backups, "latest");
    expect(Object.values(open(after).repo.getArtifact(a.id)!.files)[0]).toBe("live # Notes");
  });

  it("makes another one when asked while one is running, which may have missed the latest changes", async () => {
    const { config, backups } = setup();
    const ctx = open(config);
    make(ctx, "One");
    const running = ctx.backups.run("scheduled");
    make(ctx, "Two");
    const asked = [call(ctx, "POST"), call(ctx, "POST")];
    await running;
    expect(ctx.backups.status()).toMatchObject({ running: true });
    expect((await Promise.all(asked)).map((r) => r.body.error)).toEqual([null, null]);
    expect(readSnapshots(backups).snapshots[0]).toMatchObject({ kind: "manual", artifacts: 2 });
  });

  it("reports a failure and recovers", async () => {
    const { config, backups } = setup();
    const ctx = open(config);
    make(ctx, "One");
    rmSync(backups, { recursive: true });
    expect((await call(ctx, "POST")).body.error).toContain("Backup folder not found");
    mkdirSync(backups);
    expect((await call(ctx, "POST")).body).toMatchObject({ error: null, snapshots: 1 });
  });

  it("saves the old database before upgrading it, once per version", async () => {
    const { config, backups } = setup();
    mkdirSync(config.dataDir, { recursive: true });
    const old = new Database(config.dbPath, { create: true });
    old.exec("CREATE TABLE artifacts (id TEXT PRIMARY KEY); INSERT INTO artifacts VALUES ('x');");
    createSnapshot(config, backups, { kind: "scheduled", version: "0.0.1", now: new Date("2026-01-01") });
    old.exec("DROP TABLE artifacts;");
    old.close();
    // Replace the toy schema with a real one so the app can open it.
    const seed = open({ ...config, backupDir: null });
    make(seed, "Before upgrade");
    seed.close();

    for (let start = 0; start < 2; start++) {
      await backupBeforeUpgrade(config);
      open(config).close();
    }
    const { snapshots } = readSnapshots(backups);
    expect(snapshots.map((s) => [s.kind, s.version])).toEqual([
      ["upgrade", ATELIER_VERSION],
      ["scheduled", "0.0.1"],
    ]);
  });

  it("still starts when the backup folder is broken", async () => {
    const { config, backups } = setup();
    open({ ...config, backupDir: null }).close();
    rmSync(backups, { recursive: true });
    await backupBeforeUpgrade(config);
    expect(titles(open(config))).toEqual([]);
  });
});
