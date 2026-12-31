import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { ATELIER_VERSION } from "@atelier/shared";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import {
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

const make = (ctx: AtelierAppContext, title: string) =>
  ctx.repo.createArtifact({
    title,
    kind: "markdown",
    content: `# ${title}`,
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
    expect(taken).toMatchObject({ artifacts: 1, missingBlobs: 0 });
    expect(taken.blobs).toHaveLength(1);
    make(ctx, "Second");
    ctx.close();
    const config = stopped(live);
    rmSync(join(config.blobsDir, taken.blobs[0]!.sha256));

    const { replacedDir } = restoreSnapshot(config, backups, "latest");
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
    snap(config);
    make(ctx, "Newer");
    // A second process, as in real use.
    const run = Bun.spawnSync({
      cmd: [process.execPath, "run", join(import.meta.dir, "../src/backup/cli.ts"), "restore", "latest"],
      env: { ...process.env, ATELIER_DATA_DIR: config.dataDir, ATELIER_BACKUP_DIR: backups },
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain("still running");
    expect(titles(ctx)).toEqual(["Live", "Newer"]);
  });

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
    expect(() => verifySnapshot(backups, s, config.dataDir)).toThrow("damaged upload");
    rmSync(blob);
    expect(() => verifySnapshot(backups, s, config.dataDir)).toThrow("missing upload");
    const db = join(backups, "snapshots", `${s.id}.db.gz`);
    const bytes = readFileSync(db);
    bytes[bytes.length >> 1]! ^= 0xff;
    writeFileSync(db, bytes);
    expect(() => restoreSnapshot(config, backups, "latest")).toThrow("damaged");
  });

  it("reports a missing backup folder instead of creating it", () => {
    const { config, backups } = setup();
    make(open(config), "One");
    rmSync(backups, { recursive: true });
    expect(() => snap(config)).toThrow("Backup folder not found");
    expect(existsSync(backups)).toBe(false);
  });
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
    expect(readdirSync(join(backups, "blobs"))).toEqual([second.blobs[0]!.sha256]);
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

  it("reports a failure and recovers", async () => {
    const { config, backups } = setup();
    const ctx = open(config);
    make(ctx, "One");
    rmSync(backups, { recursive: true });
    expect((await call(ctx, "POST")).body.error).toContain("Backup folder not found");
    mkdirSync(backups);
    expect((await call(ctx, "POST")).body).toMatchObject({ error: null, snapshots: 1 });
  });

  it("saves the old database before upgrading it, once per version", () => {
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

    open(config).close();
    open(config).close();
    const { snapshots } = readSnapshots(backups);
    expect(snapshots.map((s) => [s.kind, s.version])).toEqual([
      ["upgrade", ATELIER_VERSION],
      ["scheduled", "0.0.1"],
    ]);
  });

  it("still starts when the backup folder is broken", () => {
    const { config, backups } = setup();
    open({ ...config, backupDir: null }).close();
    rmSync(backups, { recursive: true });
    expect(titles(open(config))).toEqual([]);
  });
});
