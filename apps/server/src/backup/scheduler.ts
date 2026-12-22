import { existsSync, statfsSync } from "node:fs";
import type { BackupStatus } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import type { RunSummary } from "./cli.js";
import type { SnapshotKind } from "./store.js";

const CLI = new URL("./cli.ts", import.meta.url).pathname;
const RUN_TIMEOUT_MS = 10 * 60_000;
const UPGRADE_TIMEOUT_MS = 2 * 60_000;
const LOW_DISK_BYTES = 1024 ** 3;

function command(config: AtelierConfig, kind: SnapshotKind) {
  return {
    cmd: [process.execPath, "run", CLI, "run", kind],
    env: {
      ...process.env,
      ATELIER_DATA_DIR: config.dataDir,
      ATELIER_DB_PATH: config.dbPath,
      ATELIER_BACKUP_DIR: config.backupDir!,
    },
    stdout: "pipe" as const,
    stderr: "pipe" as const,
  };
}

/** Saves the database as the previous version left it. Must run before migrations touch it. */
export function backupBeforeUpgrade(config: AtelierConfig): void {
  if (!config.backupDir || !existsSync(config.dbPath)) return;
  try {
    const run = Bun.spawnSync({ ...command(config, "upgrade"), timeout: UPGRADE_TIMEOUT_MS });
    if (!run.success) throw new Error(run.stderr.toString().trim() || "timed out");
  } catch (err) {
    // A broken backup folder must not keep Atelier from starting; the app shows the failure.
    console.error("[atelier] backup before upgrade failed:", err instanceof Error ? err.message : err);
  }
}

export class BackupScheduler {
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private child: ReturnType<typeof Bun.spawn> | null = null;
  private summary: RunSummary | null = null;
  private lastSuccessAt: string | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly config: AtelierConfig,
    /** Writes unsaved live edits to the database first. */
    private readonly beforeRun: () => void
  ) {}

  start(): void {
    if (!this.config.backupDir) return;
    this.timer = setInterval(() => void this.run("scheduled"), this.config.backupIntervalMinutes * 60_000);
    this.timer.unref?.();
    void this.run("scheduled");
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.child?.kill();
  }

  /** Joins a run already in progress. Failures are kept for `status`, never thrown. */
  run(kind: SnapshotKind): Promise<void> {
    this.running ??= this.execute(kind).finally(() => (this.running = null));
    return this.running;
  }

  private async execute(kind: SnapshotKind): Promise<void> {
    try {
      this.beforeRun();
      const child = Bun.spawn({ ...command(this.config, kind), timeout: RUN_TIMEOUT_MS });
      this.child = child;
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (code !== 0) throw new Error(stderr.trim().split("\n").pop() || "The backup took too long and was stopped");
      this.summary = JSON.parse(stdout) as RunSummary;
      this.lastSuccessAt = new Date().toISOString();
      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      console.error("[atelier] backup failed:", this.lastError);
    } finally {
      this.child = null;
    }
  }

  status(): BackupStatus {
    const dir = this.config.backupDir;
    if (!dir) return { enabled: false };
    const freeBytes = Math.min(freeSpace(this.config.dataDir), this.summary?.freeBytes ?? Infinity);
    return {
      enabled: true,
      running: this.running !== null,
      // Includes runs that found nothing new: they prove the newest snapshot is current.
      lastBackupAt: this.lastSuccessAt,
      error: this.lastError,
      snapshots: this.summary?.snapshots ?? 0,
      oldestAt: this.summary?.oldestAt ?? null,
      folder: dir,
      intervalMinutes: this.config.backupIntervalMinutes,
      freeBytes: Number.isFinite(freeBytes) ? freeBytes : null,
      lowDisk: freeBytes < LOW_DISK_BYTES,
    };
  }
}

function freeSpace(path: string): number {
  try {
    const fs = statfsSync(path);
    return fs.bavail * fs.bsize;
  } catch {
    return Infinity;
  }
}
