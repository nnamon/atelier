import { createHash, randomBytes } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** Stores bytes under their hash and returns it. The rename means a crash never leaves half a file under that name. */
export function storeBlob(blobsDir: string, bytes: Uint8Array): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = join(blobsDir, sha256);
  if (!existsSync(path)) {
    const partial = `${path}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(partial, bytes);
    renameSync(partial, path);
  }
  return sha256;
}
