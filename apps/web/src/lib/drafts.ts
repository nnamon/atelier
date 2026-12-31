import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { recall, remember } from "./storage.js";

const storageKey = (key: string) => `atelier_draft:${key}`;

function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(recall("sessionStorage", storageKey(key)) ?? "null") as T) ?? empty;
  } catch {
    return empty;
  }
}

export const commentDraft = (artifactId: string) => `comment:${artifactId}`;

export const hasDraft = (key: string) => recall("sessionStorage", storageKey(key)) !== null;

/** `useState` for something half-finished, such as a comment. It survives a reload and closing the box it is typed in. */
export function useDraft<T>(key: string, empty: T): [T, Dispatch<SetStateAction<T>>] {
  const [draft, setDraft] = useState(() => ({ key, value: read(key, empty) }));
  let current = draft;
  if (draft.key !== key) {
    current = { key, value: read(key, empty) };
    setDraft(current);
  }
  const { value } = current;
  const isEmpty = JSON.stringify(value) === JSON.stringify(empty);
  useEffect(() => {
    remember("sessionStorage", storageKey(key), isEmpty ? null : JSON.stringify(value));
  }, [key, value, isEmpty]);

  const setValue = useCallback(
    (next: SetStateAction<T>) =>
      setDraft((prev) => ({ ...prev, value: next instanceof Function ? next(prev.value) : next })),
    []
  );
  return [value, setValue];
}
