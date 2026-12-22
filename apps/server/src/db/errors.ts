export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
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
