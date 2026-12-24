import { createHash, randomBytes } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
