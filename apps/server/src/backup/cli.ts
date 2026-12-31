/**
 * Backup commands. The server uses `run` in its own process so a slow or stuck backup folder
 * never blocks editing; the others are for people.
 */
import { ATELIER_VERSION } from "@atelier/shared";
import { loadConfig } from "../config.js";
import { folderProblem, storageProblem } from "../db/errors.js";
import { holdDataFolder } from "../start.js";
import { tmpdir } from "node:os";
import { diskSpace } from "./disk.js";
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
  /** On the fuller one of the disks that hold the library and the backups. */
  freeBytes: number | null;
  lowDisk: boolean;
  /** See `SnapshotManifest`. */
  missing: string[];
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
    const disks = [diskSpace(config.dataDir), diskSpace(dir)].filter((disk) => disk !== null);
    const summary: RunSummary = {
      snapshots: snapshots.length,
      oldestAt: snapshots.at(-1)?.createdAt ?? null,
      freeBytes: disks.length > 0 ? Math.min(...disks.map((disk) => disk.freeBytes)) : null,
      lowDisk: disks.some((disk) => disk.isLow),
      missing: snapshots[0]?.missing ?? [],
    };
    console.log(JSON.stringify(summary));
    return;
  }

  if (command === "create") {
    const made = createSnapshot(config, dir, { kind: "manual", version: ATELIER_VERSION });
    if (made) pruneSnapshots(dir);
    console.log(made ? `Saved ${made.id} (${made.artifacts} artifacts)` : "Nothing changed since the last snapshot");
    if (made?.missing?.length) console.log(`Missing or damaged: ${made.missing.join(", ")}`);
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
    const checked = new Set<string>();
    for (const s of snapshots) {
      try {
        verifySnapshot(dir, s, tmpdir(), checked);
      } catch (err) {
        bad++;
        console.error(err instanceof Error ? err.message : err);
      }
    }
    console.log(`Checked ${snapshots.length + unreadable} snapshots, ${bad} bad`);
    if (bad > 0) process.exitCode = 1;
  } else {
    if (!arg) throw new Error(USAGE);
    holdDataFolder(config.dataDir, 500);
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
  const { path, dest = path } = err as { path?: string; dest?: string };
  const problem = dest ? folderProblem(err, dest) : storageProblem(err);
  console.error(problem ?? (err instanceof Error ? err.message : err));
  process.exitCode = 1;
}
