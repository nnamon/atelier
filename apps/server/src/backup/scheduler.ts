import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BackupStatus } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import type { RunSummary } from "./cli.js";
import type { SnapshotKind } from "./store.js";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const RUN_TIMEOUT_MS = 10 * 60_000;
const UPGRADE_TIMEOUT_MS = 2 * 60_000;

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

/** Saves the database as the previous version left it. Must run before the app opens it, which changes its tables. */
export async function backupBeforeUpgrade(config: AtelierConfig): Promise<void> {
  if (!config.backupDir || !existsSync(config.dbPath)) return;
  try {
    const child = Bun.spawn({ ...command(config, "upgrade"), timeout: UPGRADE_TIMEOUT_MS });
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (code !== 0) throw new Error(stderr.trim() || "timed out");
  } catch (err) {
    // A broken backup folder must not keep Atelier from starting; the app shows the failure.
    console.error("[atelier] backup before upgrade failed:", err instanceof Error ? err.message : err);
  }
}

export class BackupScheduler {
  private running: Promise<void> | null = null;
  private next: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private child: ReturnType<typeof Bun.spawn> | null = null;
  private summary: RunSummary | null = null;
  private lastSuccessAt: string | null = null;
  private lastError: string | null = null;
  private isStopped = false;

  constructor(
    private readonly config: AtelierConfig,
    /** Gets the database ready to be copied, with what is typed but not saved yet. The result is called afterwards. */
    private readonly prepare: () => () => void
  ) {}

  start(): void {
    if (!this.config.backupDir) return;
    this.timer = setInterval(() => void this.run("scheduled"), this.config.backupIntervalMinutes * 60_000);
    this.timer.unref?.();
    void this.run("scheduled");
  }

  /** After this the database may be closed. */
  stop(): void {
    this.isStopped = true;
    if (this.timer) clearInterval(this.timer);
    this.child?.kill();
  }

  /** Failures are kept for `status`, never thrown. */
  run(kind: SnapshotKind): Promise<void> {
    if (!this.running) return (this.running = this.execute(kind).finally(() => (this.running = null)));
    if (kind === "scheduled") return this.running;
    // The one in progress may have missed the latest changes.
    this.next ??= this.running.then(() => {
      this.next = null;
      return this.run(kind);
    });
    return this.next;
  }

  private async execute(kind: SnapshotKind): Promise<void> {
    let finish: (() => void) | null = null;
    try {
      finish = this.prepare();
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
      if (!this.isStopped) finish?.();
    }
  }

  status(): BackupStatus {
    const dir = this.config.backupDir;
    if (!dir) return { enabled: false };
    return {
      enabled: true,
      running: (this.running ?? this.next) !== null,
      // Includes runs that found nothing new: they prove the newest snapshot is current.
      lastBackupAt: this.lastSuccessAt,
      error: this.lastError,
      snapshots: this.summary?.snapshots ?? 0,
      oldestAt: this.summary?.oldestAt ?? null,
      folder: dir,
      intervalMinutes: this.config.backupIntervalMinutes,
      freeBytes: this.summary?.freeBytes ?? null,
      lowDisk: this.summary?.lowDisk ?? false,
      missing: this.summary?.missing ?? [],
    };
  }
}
