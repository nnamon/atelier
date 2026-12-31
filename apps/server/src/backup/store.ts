import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * A backup folder holds `snapshots/<id>.db.gz`, one `snapshots/<id>.json` manifest per snapshot,
 * and `blobs/<sha256>` for uploaded files, which snapshots share. The manifest is written last, so
 * a snapshot without one was interrupted and is ignored.
 */
export type SnapshotKind = "scheduled" | "manual" | "upgrade";

export interface SnapshotManifest {
  id: string;
  createdAt: string;
  kind: SnapshotKind;
  /** Atelier version that took the snapshot. */
  version: string;
  /** Hash of the compressed database file. */
  sha256: string;
  /** Hash of the database contents, to skip snapshots that would be identical. */
  contentHash: string;
  bytes: number;
  artifacts: number;
  blobs: Array<{ sha256: string; bytes: number }>;
  /** Uploads the database mentions whose file was already gone from the data folder. */
  missingBlobs: number;
}

export interface DataPaths {
  dbPath: string;
  blobsDir: string;
}

export const KEEP = { hourly: 24, daily: 14, weekly: 8, upgrade: 3 };

const TMP_PREFIX = ".tmp-";
const TMP_MAX_AGE_MS = 60 * 60_000;
const ID_PATTERN = /^\d{8}T\d{9}Z$/;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const snapshotsDir = (dir: string) => join(dir, "snapshots");
const dbFile = (dir: string, id: string) => join(snapshotsDir(dir), `${id}.db.gz`);
const manifestFile = (dir: string, id: string) => join(snapshotsDir(dir), `${id}.json`);
const tmpName = () => `${TMP_PREFIX}${randomBytes(6).toString("hex")}`;

/** Writes through a synced temporary file, so a crash never leaves half a file under the final name. */
function writeAtomic(folder: string, name: string, bytes: Uint8Array): void {
  const tmp = join(folder, tmpName());
  try {
    writeFileSync(tmp, bytes);
    const fd = openSync(tmp, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(folder, name));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function assertFolder(dir: string): void {
  // Creating it would hide an unplugged drive or a missing Docker mount behind "successful" backups.
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`Backup folder not found: ${dir}`);
  }
}

/** Every finished snapshot, newest first, plus how many manifests could not be read. */
export function readSnapshots(dir: string): { snapshots: SnapshotManifest[]; unreadable: number } {
  assertFolder(dir);
  if (!existsSync(snapshotsDir(dir))) return { snapshots: [], unreadable: 0 };
  const snapshots: SnapshotManifest[] = [];
  let unreadable = 0;
  for (const name of readdirSync(snapshotsDir(dir))) {
    const id = name.replace(/\.json$/, "");
    if (!name.endsWith(".json") || !ID_PATTERN.test(id)) continue;
    try {
      const manifest = JSON.parse(readFileSync(manifestFile(dir, id), "utf8")) as SnapshotManifest;
      if (manifest.id !== id || !Array.isArray(manifest.blobs)) throw new Error("malformed manifest");
      snapshots.push(manifest);
    } catch {
      unreadable++;
    }
  }
  return { snapshots: snapshots.sort((a, b) => b.id.localeCompare(a.id)), unreadable };
}

/** Database contents without the 100-byte header, whose change counters differ between equal copies. */
const contentHashOf = (db: Uint8Array) => sha256(db.subarray(100));

function inspectDatabase(path: string): { artifacts: number; blobs: string[] } {
  const db = new Database(path, { readonly: true });
  try {
    const check = db.query<{ quick_check: string }, []>("PRAGMA quick_check").all();
    if (check.length !== 1 || check[0]!.quick_check !== "ok") {
      throw new Error(`Database check failed: ${check[0]?.quick_check ?? "no result"}`);
    }
    const tables = new Set(
      db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name)
    );
    if (!tables.has("artifacts")) throw new Error("Not an Atelier database");
    const hashes = new Set<string>();
    for (const table of ["assets", "project_files", "previews"]) {
      if (!tables.has(table)) continue;
      for (const row of db.query<{ sha256: string }, []>(`SELECT DISTINCT sha256 FROM ${table}`).all()) {
        hashes.add(row.sha256);
      }
    }
    return {
      artifacts: db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM artifacts").get()!.n,
      blobs: [...hashes],
    };
  } finally {
    db.close();
  }
}

/**
 * Leaves out the documents of open tabs. They change when someone only looks at an artifact, and after a restore they
 * would let such a tab bring back what the snapshot does not have.
 */
function dropCollabDocs(path: string): void {
  const db = new Database(path);
  try {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'collab_docs'").get()) return;
    db.exec("DELETE FROM collab_docs");
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}

/** Copies the live database and uploads into `dir`. Returns null when nothing changed since the last one. */
export function createSnapshot(
  data: DataPaths,
  dir: string,
  opts: { kind: SnapshotKind; version: string; now?: Date }
): SnapshotManifest | null {
  assertFolder(dir);
  if (!existsSync(data.dbPath)) throw new Error(`Database not found: ${data.dbPath}`);
  mkdirSync(snapshotsDir(dir), { recursive: true });
  mkdirSync(join(dir, "blobs"), { recursive: true });
  for (const folder of [snapshotsDir(dir), join(dir, "blobs")]) dropStaleTemporaries(folder);

  // The copy is made next to the live database: SQLite on a synced or network folder is unreliable.
  const copy = `${data.dbPath}.${tmpName()}`;
  let raw: Uint8Array;
  let info: ReturnType<typeof inspectDatabase>;
  try {
    const live = new Database(data.dbPath);
    try {
      live.exec("PRAGMA busy_timeout = 10000;");
      live.query("VACUUM INTO ?").run(copy);
    } finally {
      live.close();
    }
    dropCollabDocs(copy);
    info = inspectDatabase(copy);
    raw = readFileSync(copy);
  } finally {
    rmSync(copy, { force: true });
  }

  const contentHash = contentHashOf(raw);
  const { snapshots } = readSnapshots(dir);
  // An upgrade always gets its own snapshot: those are kept longer than the hourly one it may equal.
  const latest = snapshots[0];
  if (opts.kind !== "upgrade" && latest?.contentHash === contentHash && existsSync(dbFile(dir, latest.id))) {
    return null;
  }

  const blobs: SnapshotManifest["blobs"] = [];
  let missingBlobs = 0;
  for (const hash of info.blobs) {
    const source = join(data.blobsDir, hash);
    if (!existsSync(source)) {
      missingBlobs++;
      continue;
    }
    const bytes = statSync(source).size;
    const target = join(dir, "blobs", hash);
    if (!existsSync(target) || statSync(target).size !== bytes) {
      const content = readFileSync(source);
      if (sha256(content) !== hash) throw new Error(`Uploaded file ${hash.slice(0, 12)} is damaged`);
      writeAtomic(join(dir, "blobs"), hash, content);
    }
    blobs.push({ sha256: hash, bytes });
  }

  const now = opts.now ?? new Date();
  const id = now.toISOString().replace(/[-:.]/g, "");
  const packed = gzipSync(raw);
  writeAtomic(snapshotsDir(dir), `${id}.db.gz`, packed);
  const manifest: SnapshotManifest = {
    id,
    createdAt: now.toISOString(),
    kind: opts.kind,
    version: opts.version,
    sha256: sha256(packed),
    contentHash,
    bytes: packed.byteLength,
    artifacts: info.artifacts,
    blobs,
    missingBlobs,
  };
  try {
    // Read back from the backup folder: this is what a restore would get.
    unpackSnapshot(dir, manifest);
  } catch (err) {
    rmSync(dbFile(dir, id), { force: true });
    throw err;
  }
  writeAtomic(snapshotsDir(dir), `${id}.json`, Buffer.from(JSON.stringify(manifest, null, 2)));
  return manifest;
}

function dropStaleTemporaries(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    const path = join(folder, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > TMP_MAX_AGE_MS) rmSync(path, { force: true });
    } catch {
      // Another run finished with it first.
    }
  }
}

function unpackSnapshot(dir: string, manifest: SnapshotManifest): Uint8Array {
  const packed = readFileSync(dbFile(dir, manifest.id));
  if (sha256(packed) !== manifest.sha256) throw new Error(`Snapshot ${manifest.id} is damaged`);
  const raw = gunzipSync(packed);
  if (contentHashOf(raw) !== manifest.contentHash) throw new Error(`Snapshot ${manifest.id} is damaged`);
  return raw;
}

/** Full check of one snapshot: the database opens and passes SQLite's check, and every upload matches its hash. */
export function verifySnapshot(dir: string, manifest: SnapshotManifest, scratchDir: string): void {
  const raw = unpackSnapshot(dir, manifest);
  const scratch = join(scratchDir, tmpName());
  try {
    writeFileSync(scratch, raw);
    inspectDatabase(scratch);
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(scratch + suffix, { force: true });
  }
  for (const blob of manifest.blobs) {
    const path = join(dir, "blobs", blob.sha256);
    if (!existsSync(path)) throw new Error(`Snapshot ${manifest.id} is missing upload ${blob.sha256.slice(0, 12)}`);
    if (sha256(readFileSync(path)) !== blob.sha256) {
      throw new Error(`Snapshot ${manifest.id} has a damaged upload ${blob.sha256.slice(0, 12)}`);
    }
  }
}

const DAY_MS = 86_400_000;
/** Weeks run Monday to Sunday, UTC; the epoch was a Thursday. */
const weekOf = (iso: string) => String(Math.floor((Date.parse(iso) / DAY_MS + 3) / 7));

/** The newest snapshot of each of the last N hours, days and weeks that have one, plus recent upgrades. */
export function snapshotsToKeep(snapshots: SnapshotManifest[]): Set<string> {
  const newestFirst = [...snapshots].sort((a, b) => b.id.localeCompare(a.id));
  const keep = new Set<string>();
  const keepNewestPer = (bucketOf: (s: SnapshotManifest) => string, limit: number) => {
    const seen = new Set<string>();
    for (const s of newestFirst) {
      const bucket = bucketOf(s);
      if (seen.has(bucket)) continue;
      if (seen.size === limit) break;
      seen.add(bucket);
      keep.add(s.id);
    }
  };
  keepNewestPer((s) => s.createdAt.slice(0, 13), KEEP.hourly);
  keepNewestPer((s) => s.createdAt.slice(0, 10), KEEP.daily);
  keepNewestPer((s) => weekOf(s.createdAt), KEEP.weekly);
  for (const s of newestFirst.filter((x) => x.kind === "upgrade").slice(0, KEEP.upgrade)) keep.add(s.id);
  return keep;
}

export function pruneSnapshots(dir: string): number {
  const { snapshots, unreadable } = readSnapshots(dir);
  const keep = snapshotsToKeep(snapshots);
  const dropped = snapshots.filter((s) => !keep.has(s.id));
  for (const s of dropped) {
    rmSync(manifestFile(dir, s.id), { force: true });
    rmSync(dbFile(dir, s.id), { force: true });
  }
  // An unreadable manifest may still need uploads nothing else mentions.
  if (unreadable === 0 && dropped.length > 0) {
    const used = new Set(snapshots.filter((s) => keep.has(s.id)).flatMap((s) => s.blobs.map((b) => b.sha256)));
    for (const { sha256: hash } of dropped.flatMap((s) => s.blobs)) {
      if (!used.has(hash)) rmSync(join(dir, "blobs", hash), { force: true });
    }
  }
  return dropped.length;
}

/** Throws when another process has the database open. Folds the write-ahead log into the main file. */
function assertNotInUse(dbPath: string): void {
  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readwrite: true, create: false });
    db.exec("PRAGMA busy_timeout = 500;");
    // Leaving WAL mode needs sole access, which an idle running server still denies.
    db.exec("PRAGMA journal_mode = DELETE;");
  } catch (err) {
    if (/locked|busy/i.test(String(err))) {
      throw new Error("Atelier is still running on this data folder. Stop it, then restore.");
    }
    // Anything else means the current database is damaged, which is a reason to restore.
  } finally {
    db?.close();
  }
}

/** Puts a snapshot in place of the current data, which is moved aside rather than deleted. */
export function restoreSnapshot(
  data: DataPaths,
  dir: string,
  wanted: string
): { manifest: SnapshotManifest; replacedDir: string | null } {
  const { snapshots } = readSnapshots(dir);
  const manifest = wanted === "latest" ? snapshots[0] : snapshots.find((s) => s.id === wanted);
  if (!manifest) throw new Error(wanted === "latest" ? "No snapshots to restore" : `No snapshot named ${wanted}`);

  mkdirSync(data.blobsDir, { recursive: true });
  const dataDir = join(data.dbPath, "..");
  mkdirSync(dataDir, { recursive: true });
  verifySnapshot(dir, manifest, dataDir);
  if (existsSync(data.dbPath)) assertNotInUse(data.dbPath);

  // Everything that can fail for lack of space happens before the current database is touched.
  for (const blob of manifest.blobs) {
    const target = join(data.blobsDir, blob.sha256);
    if (existsSync(target) && sha256(readFileSync(target)) === blob.sha256) continue;
    const tmp = join(data.blobsDir, tmpName());
    copyFileSync(join(dir, "blobs", blob.sha256), tmp);
    renameSync(tmp, target);
  }
  const staged = `${data.dbPath}.restoring`;
  writeFileSync(staged, unpackSnapshot(dir, manifest));

  let replacedDir: string | null = null;
  for (const suffix of ["", "-wal", "-shm"]) {
    if (!existsSync(data.dbPath + suffix)) continue;
    if (!replacedDir) {
      replacedDir = join(dataDir, `replaced-${new Date().toISOString().replace(/[-:.]/g, "")}`);
      mkdirSync(replacedDir);
    }
    renameSync(data.dbPath + suffix, join(replacedDir, `atelier.db${suffix}`));
  }
  renameSync(staged, data.dbPath);
  return { manifest, replacedDir };
}
