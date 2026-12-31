import { useCallback, useState } from "react";
import { recall, remember } from "./storage.js";

/** `useState` that lasts between visits. */
export function usePref<T>(key: string, fallback: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = recall("localStorage", key);
    try {
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      remember("localStorage", key, JSON.stringify(next));
    },
    [key]
  );
  return [value, set];
}
