/**
 * Backup commands. The server uses `run` in its own process so a slow or stuck backup folder
 * never blocks editing; the others are for people.
 */
import { ATELIER_VERSION } from "@atelier/shared";
import { loadConfig } from "../config.js";
import { statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  createSnapshot,
  pruneSnapshots,
  readSnapshots,
  restoreSnapshot,
  verifySnapshot,
} from "./store.js";

/** What the server learns from a run. It never reads the backup folder itself, in case that hangs. */
export interface RunSummary {
  snapshots: number;
  oldestAt: string | null;
  freeBytes: number;
}

const USAGE = `Usage: bun run backup <command>

  create            Take a snapshot now
  list              Show snapshots, newest first
  verify            Check that every snapshot can be restored
  restore <id>      Replace the current data with a snapshot, or "latest" (stop Atelier first)

Set ATELIER_BACKUP_DIR to the backup folder.`;

function main(args: string[]): void {
  const config = loadConfig({ ATELIER_MODE: "local", ...pickPaths(process.env) });
  const [command, arg] = args;
  if (!command || !["run", "create", "list", "verify", "restore"].includes(command)) throw new Error(USAGE);
  const dir = config.backupDir;
  if (!dir) throw new Error("ATELIER_BACKUP_DIR is not set");

  if (command === "run") {
    const kind = arg === "scheduled" || arg === "upgrade" ? arg : "manual";
    const upToDate = kind === "upgrade" && readSnapshots(dir).snapshots[0]?.version === ATELIER_VERSION;
    if (!upToDate && createSnapshot(config, dir, { kind, version: ATELIER_VERSION })) pruneSnapshots(dir);
    const { snapshots } = readSnapshots(dir);
    const fs = statfsSync(dir);
    const summary: RunSummary = {
      snapshots: snapshots.length,
      oldestAt: snapshots.at(-1)?.createdAt ?? null,
      freeBytes: fs.bavail * fs.bsize,
    };
    console.log(JSON.stringify(summary));
    return;
  }

  if (command === "create") {
    const made = createSnapshot(config, dir, { kind: "manual", version: ATELIER_VERSION });
    if (made) pruneSnapshots(dir);
    console.log(made ? `Saved ${made.id} (${made.artifacts} artifacts)` : "Nothing changed since the last snapshot");
    return;
  }

  const { snapshots, unreadable } = readSnapshots(dir);
  if (command === "list") {
    for (const s of snapshots) {
      console.log(`${s.id}  ${s.kind.padEnd(9)}  v${s.version}  ${s.artifacts} artifacts  ${s.blobs.length} uploads`);
    }
    console.log(`${snapshots.length} snapshots${unreadable ? `, ${unreadable} unreadable` : ""}`);
  } else if (command === "verify") {
    let bad = unreadable;
    for (const s of snapshots) {
      try {
        verifySnapshot(dir, s, tmpdir());
      } catch (err) {
        bad++;
        console.error(err instanceof Error ? err.message : err);
      }
    }
    console.log(`Checked ${snapshots.length + unreadable} snapshots, ${bad} bad`);
    if (bad > 0) process.exitCode = 1;
  } else {
    if (!arg) throw new Error(USAGE);
    const { manifest, replacedDir } = restoreSnapshot(config, dir, arg);
    console.log(`Restored ${manifest.id}: ${manifest.artifacts} artifacts, ${manifest.blobs.length} uploads`);
    if (replacedDir) console.log(`The previous database is in ${replacedDir}`);
  }
}

/** Backups need only the folders, so the owner secret is not required here. */
function pickPaths(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const { ATELIER_DATA_DIR, ATELIER_DB_PATH, ATELIER_BACKUP_DIR } = env;
  return { ATELIER_DATA_DIR, ATELIER_DB_PATH, ATELIER_BACKUP_DIR };
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
