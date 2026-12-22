import { useCallback, useState } from "react";

/** `useState` persisted to localStorage; tolerates storage being unavailable or corrupt. */
export function usePref<T>(key: string, fallback: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Private mode: the preference just lasts for this page.
      }
    },
    [key]
  );
  return [value, set];
}
