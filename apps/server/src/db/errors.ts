export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** The caller's `ifVersion` is no longer the latest version. */
export class VersionConflictError extends ConflictError {
  constructor(
    expected: number,
    public readonly currentVersion: number
  ) {
    super(
      `Now at v${currentVersion}, not v${expected}. See what changed with a diff from v${expected}, then retry with ifVersion ${currentVersion}.`
    );
    this.name = "VersionConflictError";
  }
}

/** An agent's update would undo what people changed, and nothing says that it knows. */
export class OverwriteError extends ConflictError {
  constructor(undone: string[], currentVersion: number) {
    const more = undone.length > 5 ? ` and ${undone.length - 5} more` : "";
    super(
      `This would undo what people changed: ${undone.slice(0, 5).join(", ")}${more}. ` +
        `Read v${currentVersion} and keep them, or patch only the passages you want to change. ` +
        `If they are meant to go, send this again with ifVersion ${currentVersion}.`
    );
    this.name = "OverwriteError";
  }
}

export class PatchConflictError extends Error {
  constructor(
    message: string,
    public readonly filePath: string,
    public readonly currentContent: string,
    public readonly targetText?: string
  ) {
    super(message);
    this.name = "PatchConflictError";
  }
}

/** Why the data folder could not be written, for people to read. Null when that is not what went wrong. */
export function storageProblem(err: unknown): string | null {
  const code = String((err as { code?: unknown } | null)?.code ?? "");
  if (/^(ENOSPC|EDQUOT|SQLITE_FULL)/.test(code)) return "the disk is full";
  if (/^(EROFS|EACCES|EPERM|SQLITE_READONLY|SQLITE_CANTOPEN)/.test(code)) return "the data folder is read-only";
  if (/^(EIO|SQLITE_IOERR|SQLITE_CORRUPT)/.test(code)) return "the disk reported an error";
  return null;
}

/** What to tell whoever wanted something saved. A disk error's own text names internal files and explains nothing. */
export function describeError(err: unknown): string {
  const problem = storageProblem(err);
  if (problem) return `Could not save: ${problem}`;
  return err instanceof Error ? err.message : String(err);
}
