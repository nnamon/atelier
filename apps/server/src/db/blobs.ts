import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  throw new Error(`Too large: ${formatBytes(bytes.byteLength)}. A file can have up to ${formatBytes(limit)}.`);
}

/** Files that would be empty after a power cut. */
const unsynced = new Set<string>();

/** Stores bytes under their hash and returns it. Await `syncBlobs` before you tell anybody that they are saved. */
export function storeBlob(blobsDir: string, bytes: Uint8Array): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = join(blobsDir, sha256);
  if (statSync(path, { throwIfNoEntry: false })?.size !== bytes.byteLength) {
    const partial = `${path}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(partial, bytes);
    renameSync(partial, path);
    unsynced.add(path);
  }
  return sha256;
}

/** Waits until the disk has everything that was stored so far. */
export async function syncBlobs(): Promise<void> {
  const paths = [...unsynced];
  const syncNext = async () => {
    for (let path = paths.pop(); path; path = paths.pop()) {
      if (existsSync(path)) {
        const file = await open(path, "r+");
        await file.sync().finally(() => file.close());
      }
      unsynced.delete(path);
    }
  };
  await Promise.all(Array.from({ length: 16 }, syncNext));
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
