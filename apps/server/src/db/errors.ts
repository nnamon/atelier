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
