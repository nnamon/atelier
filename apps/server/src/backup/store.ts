import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * A backup folder holds `snapshots/<id>.slim.db.gz` and one `snapshots/<id>.json` manifest per snapshot. What takes the
 * room is in `blobs`, once for all snapshots: uploaded files as `<sha256>` and the texts of all versions as `<sha256>.gz`.
 * The manifest is written last, so a snapshot without one was interrupted and is ignored.
 *
 * Until 0.7.0 the database, then called `<id>.db.gz`, had its texts in it. Those versions don't find the new ones, which
 * keeps them from restoring a library without any text.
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
  /** The texts that are missing in the database file. Left out when it has them all. */
  texts?: string[];
  /** Uploads that are gone or damaged, and that no earlier snapshot has either, as `<artifact or project>/<file>`. */
  missing?: string[];
}

export interface DataPaths {
  dbPath: string;
  blobsDir: string;
}

export const KEEP = { hourly: 24, daily: 14, weekly: 8, upgrade: 3, manual: 5 };

const TMP_PREFIX = ".tmp-";
const TMP_MAX_AGE_MS = 60 * 60_000;
/** For a copy of the database, if Atelier writes so much meanwhile that it has to be made again. */
const COPY_TIMEOUT_MS = 60_000;
const ID_PATTERN = /^\d{8}T\d{9}Z$/;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const snapshotsDir = (dir: string) => join(dir, "snapshots");
const dbFile = (dir: string, { id, texts }: Pick<SnapshotManifest, "id" | "texts">) =>
  join(snapshotsDir(dir), texts ? `${id}.slim.db.gz` : `${id}.db.gz`);
const manifestFile = (dir: string, id: string) => join(snapshotsDir(dir), `${id}.json`);
const tmpName = () => `${TMP_PREFIX}${randomBytes(6).toString("hex")}`;
const textFile = (hash: string) => `${hash}.gz`;
/** What a snapshot needs from `blobs`. */
const sharedFiles = ({ blobs, texts = [] }: SnapshotManifest) => [...blobs.map((b) => b.sha256), ...texts.map(textFile)];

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

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size;

const removeDatabase = (path: string) => {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
};

/** Null if the file is gone or damaged. */
function readIntact(path: string, hash: string): Buffer | null {
  try {
    const bytes = readFileSync(path);
    return sha256(bytes) === hash ? bytes : null;
  } catch {
    return null;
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

/** Changes when SQLite starts its log over, which it only does once all of it is in the database. */
function logStart(dbPath: string): string {
  const head = Buffer.alloc(32);
  let length = 0;
  try {
    const fd = openSync(`${dbPath}-wal`, "r");
    try {
      length = readSync(fd, head, 0, head.length, 0);
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    if ((err as { code?: string }).code !== "ENOENT") throw err;
  }
  if (length === head.length) return head.toString("hex");
  const { mtimeMs, size } = statSync(dbPath);
  return `${mtimeMs} ${size}`;
}

/**
 * Copies a database that Atelier may be writing to, without opening it. Some folders have no working file locks, such as
 * those that Docker Desktop shares with a container. There SQLite would take this process for the only user of the
 * database, and throw away the log that Atelier is still writing to.
 * Nor can Atelier's own process do this: when it closes a file, its locks on that file are gone.
 */
export function copyDatabase(dbPath: string, copy: string): void {
  const giveUpAt = Date.now() + COPY_TIMEOUT_MS;
  for (;;) {
    removeDatabase(copy);
    const before = logStart(dbPath);
    copyFileSync(dbPath, copy);
    try {
      copyFileSync(`${dbPath}-wal`, `${copy}-wal`);
    } catch (err) {
      if ((err as { code?: string }).code !== "ENOENT") throw err;
    }
    // What went from the log into the database meanwhile, and may be copied in part, is then still in the log's copy.
    if (logStart(dbPath) === before) return;
    if (Date.now() > giveUpAt) throw new Error("Database busy: backup copy timed out after 60s. Try again later.");
    Bun.sleepSync(50);
  }
}

/** Database contents without the 100-byte header, whose change counters differ between equal copies. */
const contentHashOf = (db: Uint8Array) => sha256(db.subarray(100));

const tablesOf = (db: Database): Set<string> =>
  new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));

const UPLOADS = {
  previews: "SELECT sha256, NULL AS name FROM previews",
  project_files: "SELECT sha256, slug || '/' || path AS name FROM project_files JOIN projects ON projects.id = project_id",
  assets: "SELECT sha256, slug || '/' || filename AS name FROM assets JOIN artifacts ON artifacts.id = artifact_id",
};

/** `blobs` maps the hash of each upload to a file that has it, or to null for the pictures in the library. */
function inspectDatabase(path: string): { artifacts: number; blobs: Map<string, string | null> } {
  const db = new Database(path, { readonly: true });
  try {
    const check = db.query<{ quick_check: string }, []>("PRAGMA quick_check").all();
    if (check.length !== 1 || check[0]!.quick_check !== "ok") {
      throw new Error(`Database check failed: ${check[0]?.quick_check ?? "no result"}`);
    }
    const tables = tablesOf(db);
    if (!tables.has("artifacts")) throw new Error("Not an Atelier database");
    const blobs = new Map<string, string | null>();
    for (const [table, select] of Object.entries(UPLOADS)) {
      if (!tables.has(table)) continue;
      for (const row of db.query<{ sha256: string; name: string | null }, []>(select).all()) {
        blobs.set(row.sha256, row.name);
      }
    }
    return { artifacts: db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM artifacts").get()!.n, blobs };
  } finally {
    db.close();
  }
}

/**
 * Moves the texts from a copy of the database to the backup folder, and returns their hashes. Also leaves out
 * - the search index, which the server makes again when it starts without one,
 * - the documents of open tabs. They change when someone only looks at an artifact, and after a restore they would let such
 *   a tab bring back what the snapshot does not have.
 */
function slimDown(copy: string, blobsDir: string): string[] {
  const db = new Database(copy);
  try {
    // Leaving the WAL mode puts the copied log into the copied database.
    db.exec("PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF;");
    const tables = tablesOf(db);
    if (tables.has("artifact_fts")) db.exec("DROP TABLE artifact_fts");
    for (const table of ["index_queue", "collab_docs", "unused_files"]) {
      if (tables.has(table)) db.exec(`DELETE FROM ${table}`);
    }

    const texts: string[] = [];
    if (tables.has("blobs")) {
      const stored = new Set(readdirSync(blobsDir));
      const read = db.query<{ content: string }, [string]>("SELECT content FROM blobs WHERE hash = ?");
      const empty = db.query("UPDATE blobs SET content = '' WHERE hash = ?");
      for (const { hash } of db.query<{ hash: string }, []>("SELECT hash FROM blobs ORDER BY hash").all()) {
        if (!stored.has(textFile(hash))) {
          const text = Buffer.from(read.get(hash)!.content);
          if (sha256(text) !== hash) continue; // Not a text that UTF-8 can hold. It stays where it is.
          writeAtomic(blobsDir, textFile(hash), gzipSync(text));
        }
        empty.run(hash);
        texts.push(hash);
      }
    }
    db.exec("VACUUM");
    return texts;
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
  const dataDir = dirname(data.dbPath);
  for (const folder of [snapshotsDir(dir), join(dir, "blobs"), dataDir]) dropStaleTemporaries(folder);

  // The copy is made next to the live database: SQLite on a synced or network folder is unreliable.
  const copy = join(dataDir, tmpName());
  let raw: Uint8Array;
  let texts: string[];
  let info: ReturnType<typeof inspectDatabase>;
  try {
    copyDatabase(data.dbPath, copy);
    texts = slimDown(copy, join(dir, "blobs"));
    info = inspectDatabase(copy);
    raw = readFileSync(copy);
  } finally {
    removeDatabase(copy);
  }

  const contentHash = contentHashOf(raw);
  const { snapshots } = readSnapshots(dir);
  // Those made by hand or before an upgrade are kept longer than the hourly one that they may equal.
  const latest = snapshots[0];
  const isEnough = opts.kind === "scheduled" || (opts.kind === "manual" && latest?.kind === "manual");
  if (isEnough && latest?.contentHash === contentHash && existsSync(dbFile(dir, latest))) return null;

  const blobs: SnapshotManifest["blobs"] = [];
  const missing: string[] = [];
  for (const [hash, name] of info.blobs) {
    const source = join(data.blobsDir, hash);
    const target = join(dir, "blobs", hash);
    let bytes = sizeOf(target);
    if (bytes === undefined || bytes !== sizeOf(source)) {
      const live = readIntact(source, hash);
      if (live) writeAtomic(join(dir, "blobs"), hash, live);
      bytes = (live ?? readIntact(target, hash))?.byteLength;
    }
    if (bytes !== undefined) blobs.push({ sha256: hash, bytes });
    else if (name) missing.push(name);
  }

  const now = opts.now ?? new Date();
  const id = now.toISOString().replace(/[-:.]/g, "");
  const packed = gzipSync(raw);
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
    texts,
    missing,
  };
  writeAtomic(snapshotsDir(dir), basename(dbFile(dir, manifest)), packed);
  try {
    // Read back from the backup folder: this is what a restore would get.
    unpackSnapshot(dir, manifest);
  } catch (err) {
    rmSync(dbFile(dir, manifest), { force: true });
    throw err;
  }
  writeAtomic(snapshotsDir(dir), `${id}.json`, Buffer.from(JSON.stringify(manifest, null, 2)));
  return manifest;
}

function dropStaleTemporaries(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!name.includes(TMP_PREFIX)) continue;
    const path = join(folder, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > TMP_MAX_AGE_MS) rmSync(path, { force: true });
    } catch {
      // Another run finished with it first.
    }
  }
}

function unpackSnapshot(dir: string, manifest: SnapshotManifest): Uint8Array {
  const packed = readFileSync(dbFile(dir, manifest));
  if (sha256(packed) !== manifest.sha256) throw new Error(`Snapshot ${manifest.id} failed checksum verification (corrupt)`);
  const raw = gunzipSync(packed);
  if (contentHashOf(raw) !== manifest.contentHash) throw new Error(`Snapshot ${manifest.id} failed checksum verification (corrupt)`);
  return raw;
}

/** Reads a file from `blobs`, and makes sure that it is what its name says. */
function readShared(dir: string, name: string): Buffer {
  const path = join(dir, "blobs", name);
  const packed = readFileSync(path);
  try {
    const bytes = name.endsWith(".gz") ? gunzipSync(packed) : packed;
    if (sha256(bytes) === basename(name, ".gz")) return bytes;
  } catch {
    // Not a zip file any more.
  }
  throw new Error(`Backup blob ${path} failed checksum verification (corrupt)`);
}

/**
 * Full check of one snapshot: the database opens and passes SQLite's check, and every upload and text matches its hash.
 * `checked` saves checking a file again that other snapshots share.
 */
export function verifySnapshot(
  dir: string,
  manifest: SnapshotManifest,
  scratchDir: string,
  checked = new Set<string>()
): void {
  const raw = unpackSnapshot(dir, manifest);
  const scratch = join(scratchDir, tmpName());
  try {
    writeFileSync(scratch, raw);
    inspectDatabase(scratch);
  } finally {
    removeDatabase(scratch);
  }
  for (const name of sharedFiles(manifest)) {
    if (checked.has(name)) continue;
    try {
      readShared(dir, name);
    } catch (err) {
      throw new Error(`Snapshot ${manifest.id} can't be restored: ${(err as Error).message}`);
    }
    checked.add(name);
  }
}

const DAY_MS = 86_400_000;
/** Weeks run Monday to Sunday, UTC; the epoch was a Thursday. */
const weekOf = (iso: string) => String(Math.floor((Date.parse(iso) / DAY_MS + 3) / 7));

/** The newest snapshot of each of the last N hours, days and weeks that have one, plus the last upgrades and manual ones. */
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
  for (const kind of ["upgrade", "manual"] as const) {
    for (const s of newestFirst.filter((x) => x.kind === kind).slice(0, KEEP[kind])) keep.add(s.id);
  }
  return keep;
}

export function pruneSnapshots(dir: string): number {
  const { snapshots, unreadable } = readSnapshots(dir);
  const keep = snapshotsToKeep(snapshots);
  const dropped = snapshots.filter((s) => !keep.has(s.id));
  for (const s of dropped) {
    rmSync(manifestFile(dir, s.id), { force: true });
    rmSync(dbFile(dir, s), { force: true });
  }
  // An unreadable manifest may still need files nothing else mentions.
  if (unreadable === 0 && dropped.length > 0) {
    const used = new Set(snapshots.filter((s) => keep.has(s.id)).flatMap(sharedFiles));
    for (const name of new Set(dropped.flatMap(sharedFiles))) {
      if (!used.has(name)) rmSync(join(dir, "blobs", name), { force: true });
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

function putTextsBack(dbPath: string, dir: string, texts: string[]): void {
  const db = new Database(dbPath);
  try {
    const put = db.query("UPDATE blobs SET content = ? WHERE hash = ?");
    db.transaction(() => {
      for (const hash of texts) put.run(readShared(dir, textFile(hash)).toString(), hash);
    })();
  } finally {
    db.close();
  }
}

/** Keeps the uploads of a replaced database, which the server would delete a week later. Takes no room. */
function linkUploads(blobsDir: string, folder: string): void {
  mkdirSync(folder);
  try {
    for (const name of readdirSync(blobsDir)) linkSync(join(blobsDir, name), join(folder, name));
  } catch {
    // The disk can't link. That is no reason not to restore.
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
  for (const suffix of ["", "-journal"]) rmSync(staged + suffix, { force: true });
  writeFileSync(staged, unpackSnapshot(dir, manifest));
  if (manifest.texts) putTextsBack(staged, dir, manifest.texts);

  let replacedDir: string | null = null;
  for (const suffix of ["", "-wal", "-shm"]) {
    if (!existsSync(data.dbPath + suffix)) continue;
    if (!replacedDir) {
      replacedDir = join(dataDir, `replaced-${new Date().toISOString().replace(/[-:.]/g, "")}`);
      mkdirSync(replacedDir);
      linkUploads(data.blobsDir, join(replacedDir, "blobs"));
    }
    renameSync(data.dbPath + suffix, join(replacedDir, `atelier.db${suffix}`));
  }
  renameSync(staged, data.dbPath);
  return { manifest, replacedDir };
}
