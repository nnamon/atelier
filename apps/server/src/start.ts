import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlink, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { StartError, type AtelierConfig } from "./config.js";
import { codeOf, folderProblem } from "./db/errors.js";

/** How often a running Atelier looks whether another one asks for it, and how long that one waits for the answer. */
const ANSWER_MS = 500;
const PATIENCE_MS = 3000;

const inUse = (dir: string) => new StartError(`Another Atelier instance is already using ${dir}. Stop it before starting a new one.`);

/** The system takes this lock back when the process ends. */
function lock(dir: string, waitMs: number): () => void {
  const db = new Database(join(dir, "atelier.lock"), { create: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${waitMs}`);
    db.exec("BEGIN EXCLUSIVE");
  } catch (err) {
    db.close();
    throw codeOf(err).startsWith("SQLITE_BUSY") ? inUse(dir) : err;
  }
  return () => db.close();
}

/** Does something with a file that only one can do. */
function isFirst(run: () => void, unless: "EEXIST" | "ENOENT"): boolean {
  try {
    run();
    return true;
  } catch (err) {
    if (codeOf(err) === unless) return false;
    throw err;
  }
}

/**
 * For folders without working locks, such as those that Docker Desktop shares, where everybody gets the same one.
 * Who uses a folder leaves a file in it. A second one that finds this file adds another, which the first one removes if it
 * still runs.
 */
function claim(dir: string): () => void {
  const owner = join(dir, "atelier.running");
  const question = join(dir, "atelier.question");
  const me = `${hostname()} ${process.pid}`;
  // It can be from this very process, or from this container before it crashed.
  if (!isFirst(() => writeFileSync(owner, me, { flag: "wx" }), "EEXIST") && readFileSync(owner, "utf8") !== me) {
    writeFileSync(question, me);
    const giveUpAt = performance.now() + PATIENCE_MS;
    while (existsSync(question) && performance.now() < giveUpAt) Bun.sleepSync(50);
    // If two start at the same time, one of them moves it away, and is an answer to the other one. On a Mac, both could
    // delete it.
    if (!isFirst(() => renameSync(question, owner), "ENOENT")) throw inUse(dir);
    writeFileSync(owner, me);
  }
  const answers = setInterval(() => unlink(question, () => {}), ANSWER_MS);
  answers.unref();
  return () => {
    clearInterval(answers);
    rmSync(owner, { force: true });
  };
}

/**
 * Keeps other Ateliers off a data folder until this one ends, however it ends. Each has the open documents in memory, so
 * two at once would undo each other's changes. The result lets others in before that.
 */
export function holdDataFolder(dir: string, waitMs = 5000): () => void {
  mkdirSync(dir, { recursive: true });
  const held: Array<() => void> = [];
  const release = () => {
    process.off("exit", release);
    while (held.length > 0) held.pop()!();
  };
  for (const hold of [() => lock(dir, waitMs), () => claim(dir)]) {
    try {
      held.push(hold());
    } catch (err) {
      if (err instanceof StartError) {
        release();
        throw err;
      }
      // Whatever else it is, opening the library runs into it too, and says so.
    }
  }
  process.on("exit", release);
  return release;
}

/** Why Atelier could not start, for whoever reads its log. Null when only the error itself can tell. */
export function startProblem(err: unknown, config: AtelierConfig | null): string | null {
  if (err instanceof StartError) return err.message;
  if (!config) return null;
  const { host, port, dataDir, dbPath } = config;
  const code = codeOf(err);
  const { syscall } = (err ?? {}) as { syscall?: unknown };
  if (code === "EADDRINUSE") return `Port ${port} on ${host} is already in use. Set ATELIER_PORT to use a different port.`;
  if (syscall === "listen" || syscall === "getaddrinfo") return `Cannot listen on ${host}:${port} (${code}).`;
  if (/^(EEXIST|ENOTDIR)/.test(code)) return `${dataDir} is not a directory.`;
  if (/^SQLITE_(NOTADB|CORRUPT)/.test(code)) return `${dbPath} is corrupt. See "Backups" in README.md to restore a snapshot.`;
  return folderProblem(err, dataDir);
}
