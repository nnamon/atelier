type Kind = "localStorage" | "sessionStorage";

/** Reads browser storage. Some privacy settings make even looking at it an error; then nothing is known. */
export function recall(kind: Kind, key: string): string | null {
  try {
    return globalThis[kind].getItem(key);
  } catch {
    return null;
  }
}

/** Writes to browser storage. Returns whether that worked: it can also be full. */
export function remember(kind: Kind, key: string, value: string): boolean {
  try {
    globalThis[kind].setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
