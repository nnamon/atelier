type Kind = "localStorage" | "sessionStorage";

/** Reads browser storage. Some privacy settings make even looking at it an error; then nothing is known. */
export function recall(kind: Kind, key: string): string | null {
  try {
    return globalThis[kind].getItem(key);
  } catch {
    return null;
  }
}

/** Writes to browser storage, or removes what is there with null. Returns whether that worked: it can also be full. */
export function remember(kind: Kind, key: string, value: string | null): boolean {
  try {
    if (value === null) globalThis[kind].removeItem(key);
    else globalThis[kind].setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
