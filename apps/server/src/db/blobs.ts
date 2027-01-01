import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { formatBytes } from "@atelier/shared";

/** What a stored file is, and where it lies. */
export interface StoredFile {
  name: string;
  mimeType: string;
  sha256: string;
  location: string;
}

/** Null if the bytes are gone. */
export function findBlob(blobsDir: string, name: string, mimeType: string, sha256: string): StoredFile | null {
  const location = join(blobsDir, sha256);
  return existsSync(location) ? { name, mimeType, sha256, location } : null;
}

export function checkSize(bytes: Uint8Array, limit: number): void {
  if (bytes.byteLength <= limit) return;
  throw new Error(`File too large (${formatBytes(bytes.byteLength)}). Maximum file size is ${formatBytes(limit)}.`);
}

/** Writes a new file and fsyncs it. */
function writeSynced(path: string, bytes: Uint8Array): void {
  const file = openSync(path, "wx");
  try {
    writeFileSync(file, bytes);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/**
 * Stores bytes under their SHA-256 and returns it. The file is fsynced before it is renamed to its final path, so a power
 * cut can't leave an empty or partial blob there. Await `syncBlobs` before reporting that the bytes are saved.
 */
export function storeBlob(blobsDir: string, bytes: Uint8Array): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = join(blobsDir, sha256);
  if (statSync(path, { throwIfNoEntry: false })?.size === bytes.byteLength) return sha256;
  const partial = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeSynced(partial, bytes);
    renameSync(partial, path);
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  }
  return sha256;
}

/** Fsyncs the blob directory, so that the renames of stored blobs are durable. */
export async function syncBlobs(blobsDir: string): Promise<void> {
  try {
    const folder = await open(blobsDir, "r");
    await folder.sync().finally(() => folder.close());
  } catch {
    // Some file systems can't fsync a directory. SQLite ignores this error, too.
  }
}

const KEEP_UNUSED_MS = 7 * 86_400_000;
/** Also what a crash left half-written. */
const OWN_NAME = /^([0-9a-f]{64}(\.|$)|\.tmp-)/;

/**
 * Deletes the files that nothing has referred to for a week. Not at once: a server that was started with an empty or an
 * older database would delete nearly everything.
 */
export function dropUnusedBlobs(db: Database, blobsDir: string, now = Date.now()): void {
  const used = new Set(
    db
      .query<{ sha256: string }, []>(
        `SELECT sha256 FROM assets UNION SELECT sha256 FROM project_files UNION SELECT sha256 FROM previews`
      )
      .all()
      .map((row) => row.sha256)
  );
  const unused = JSON.stringify(readdirSync(blobsDir).filter((name) => OWN_NAME.test(name) && !used.has(name)));
  db.query(`DELETE FROM unused_files WHERE name NOT IN (SELECT value FROM json_each(?))`).run(unused);
  db.query(`INSERT OR IGNORE INTO unused_files (name, since) SELECT value, ? FROM json_each(?)`).run(now, unused);
  const expired = db
    .query<{ name: string }, [number]>(`DELETE FROM unused_files WHERE since < ? RETURNING name`)
    .all(now - KEEP_UNUSED_MS);
  for (const { name } of expired) rmSync(join(blobsDir, name), { force: true });
}
