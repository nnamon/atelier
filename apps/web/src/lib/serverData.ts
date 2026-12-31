import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";
import { isSignedOut, isTemporary } from "./api.js";

/** Happens to `window` when a page has nothing to show because nobody is signed in any more. */
export const SIGNED_OUT = "atelier:signed-out";

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 5_000;
/** A tab that nobody looks at is at most this far behind. */
const HIDDEN_WAIT_MS = 10_000;

export interface ServerData<T> {
  /** The latest answer. It stays when a later request fails: it is still the best there is. */
  data: T | null;
  /** Why there is no answer: the server refused. */
  error: Error | null;
  /** Why there is no answer yet: the server can't be reached. It is asked again until it can. */
  isUnreachable: boolean;
}

function waitFor(target: EventTarget, event: string, maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      resolve();
    };
    const timer = setTimeout(done, maxMs);
    target.addEventListener(event, done);
  });
}

/** Waits, but not longer than until the network is back. */
export const pause = (ms: number) => waitFor(window, "online", ms);

/** Waits until somebody looks at this tab, or for a while: it should be up to date when they come back. */
export async function whenSeen(): Promise<void> {
  if (document.visibilityState === "hidden") await waitFor(document, "visibilitychange", HIDDEN_WAIT_MS);
}

/**
 * Asks the server for something, and again on every `reload`. Only one request runs at a time, so an old answer can't
 * replace a newer one, and a burst of changes takes one more request instead of one each. A tab that nobody looks at takes its
 * time once it has something to show.
 */
export function keepLoaded<T>(load: () => Promise<T>, onChange: (next: ServerData<T>) => void) {
  let running: Promise<void> | null = null;
  let isStale = false;
  let isStopped = false;
  let hasData = false;

  const run = async () => {
    let wait = FIRST_RETRY_MS;
    while (isStale && !isStopped) {
      if (hasData) await whenSeen();
      isStale = false;
      try {
        const data = await load();
        hasData = true;
        if (!isStopped) onChange({ data, error: null, isUnreachable: false });
      } catch (err) {
        if (isStopped || hasData) continue;
        const isUnreachable = isTemporary(err);
        onChange({ data: null, error: isUnreachable ? null : (err as Error), isUnreachable });
        if (isSignedOut(err)) window.dispatchEvent(new Event(SIGNED_OUT));
        if (!isUnreachable) continue;
        await pause(wait);
        wait = Math.min(2 * wait, MAX_RETRY_MS);
        isStale = true;
      }
    }
    running = null;
  };

  return {
    /** Resolves when the answer to a request made from now on is in. */
    reload(): Promise<void> {
      isStale = true;
      return (running ??= run());
    },
    stop(): void {
      isStopped = true;
    },
  };
}

/**
 * `keepLoaded` for a component. When `deps` change it asks for something else, and shows what it had until that arrives.
 * When `version` changes it asks for the same thing again.
 */
export function useServerData<T>(load: () => Promise<T>, deps: DependencyList, version?: unknown) {
  const [state, setState] = useState<ServerData<T>>({ data: null, error: null, isUnreachable: false });
  const loader = useRef<ReturnType<typeof keepLoaded<T>> | null>(null);
  const loadedVersion = useRef(version);

  useEffect(() => {
    const own = keepLoaded(load, setState);
    loader.current = own;
    void own.reload();
    return own.stop;
  }, deps);

  const reload = useCallback(async () => loader.current?.reload(), []);
  useEffect(() => {
    if (loadedVersion.current === version) return;
    loadedVersion.current = version;
    void reload();
  }, [version, reload]);

  return { ...state, reload };
}
