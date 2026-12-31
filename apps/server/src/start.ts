import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { StartError, type AtelierConfig } from "./config.js";
import { codeOf, folderProblem } from "./db/errors.js";

/**
 * Keeps other Ateliers off a data folder until this one ends, however it ends. Each has the open documents in memory, so
 * two at once would undo each other's changes. The result has to be kept: the lock goes with it.
 */
export function holdDataFolder(dir: string, waitMs = 5000): Database | null {
  mkdirSync(dir, { recursive: true });
  try {
    const lock = new Database(join(dir, "atelier.lock"), { create: true });
    lock.exec(`PRAGMA busy_timeout = ${waitMs}`);
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (err) {
    if (codeOf(err).startsWith("SQLITE_BUSY")) throw new StartError(`another Atelier is using ${dir}. Stop that one first.`);
    // Whatever it is, opening the library runs into it too, and says so.
    return null;
  }
}

/** Why Atelier could not start, for whoever reads its log. Null when only the error itself can tell. */
export function startProblem(err: unknown, config: AtelierConfig | null): string | null {
  if (err instanceof StartError) return err.message;
  if (!config) return null;
  const { host, port, dataDir, dbPath } = config;
  const code = codeOf(err);
  const { syscall } = (err ?? {}) as { syscall?: unknown };
  if (code === "EADDRINUSE") return `port ${port} of ${host} is in use. ATELIER_PORT sets another one.`;
  if (syscall === "listen" || syscall === "getaddrinfo") return `cannot listen on ${host}:${port} (${code}).`;
  if (/^(EEXIST|ENOTDIR)/.test(code)) return `${dataDir} is not a folder.`;
  if (/^SQLITE_(NOTADB|CORRUPT)/.test(code)) return `${dbPath} is damaged. "Backups" in the README says how to restore one.`;
  return folderProblem(err, dataDir);
}
