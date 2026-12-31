import { api, isTemporary } from "./api.js";
import { pause } from "./serverData.js";

const RETRY_MS = 2_000;

/** Tells the changes made here from everyone else's. Not kept anywhere, because a duplicated tab would have the same. */
const TAB = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

type Listener = (key: string, value: unknown) => void;

interface Change {
  /** Undefined removes the entry. */
  value: unknown;
  isSent: boolean;
  arrived: Promise<void>;
}

/** Reads something as soon as the server can be reached. */
async function insist<T>(read: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await read();
    } catch (err) {
      if (!isTemporary(err)) throw err;
    }
    await pause(RETRY_MS);
  }
}

/** `atelier.storage` in the studio: everyone who opens the artifact shares it. */
class SharedStorage {
  /** What is on its way to the server. */
  private readonly changes = new Map<string, Change>();
  /** What the page last said or heard about each entry, as JSON; "" where there is none. Each time it is another object. */
  private readonly known = new Map<string, { json: string }>();
  private readonly listeners = new Set<Listener>();
  /** Entries that others have changed since they were read. Null means it could be any. */
  private stale: Set<string> | null = new Set();
  private checking: Promise<void> | null = null;

  constructor(private readonly artifactId: string) {}

  async get(key: string): Promise<unknown> {
    await this.changes.get(key)?.arrived.catch(() => {});
    const before = this.known.get(key);
    const { found, value } = await insist(() => api.getKv(this.artifactId, key));
    const current = found ? value : undefined;
    if (this.known.get(key) === before) this.learn(key, current);
    return current;
  }

  async list(): Promise<Record<string, unknown>> {
    await this.arrivals();
    const before = new Map(this.known);
    const { entries } = await insist(() => api.listKv(this.artifactId));
    for (const { key, value } of entries) if (this.known.get(key) === before.get(key)) this.learn(key, value);
    return Object.fromEntries(entries.map(({ key, value }) => [key, value]));
  }

  /**
   * Stores what the page wants to keep, once the request before it is through. Two at once can arrive in the wrong order,
   * and then the older value would stay. While something is on its way only the newest value waits.
   */
  set(key: string, value: unknown): Promise<void> {
    this.learn(key, value);
    const before = this.changes.get(key);
    if (before && !before.isSent) {
      before.value = value;
      return before.arrived;
    }
    const change: Change = { value, isSent: false, arrived: Promise.resolve() };
    change.arrived = (async () => {
      await before?.arrived.catch(() => {});
      try {
        await this.send(key, change);
      } finally {
        if (this.changes.get(key) === change) this.changes.delete(key);
      }
    })();
    this.changes.set(key, change);
    return change.arrived;
  }

  listen(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Others have changed this entry, or any while there was no connection. The page hears what is there now. */
  check(key?: string): Promise<void> {
    if (this.listeners.size === 0) return Promise.resolve();
    if (key === undefined) this.stale = null;
    else this.stale?.add(key);
    return (this.checking ??= this.readStale().finally(() => (this.checking = null)));
  }

  private learn(key: string, value: unknown): void {
    this.known.set(key, { json: JSON.stringify(value) ?? "" });
  }

  private async arrivals(): Promise<void> {
    await Promise.all([...this.changes.values()].map((change) => change.arrived.catch(() => {})));
  }

  private async send(key: string, change: Change): Promise<void> {
    for (;;) {
      change.isSent = true;
      const { value } = change;
      try {
        await (value === undefined ? api.deleteKv(this.artifactId, key, TAB) : api.setKv(this.artifactId, key, value, TAB));
        return;
      } catch (err) {
        if (!isTemporary(err)) throw err;
      }
      change.isSent = false;
      await pause(RETRY_MS);
    }
  }

  private async readStale(): Promise<void> {
    while (this.stale === null || this.stale.size > 0) {
      const keys = this.stale;
      this.stale = new Set();
      await this.arrivals();
      const before = new Map(this.known);
      const now = new Map<string, unknown>([...(keys ?? before.keys())].map((key) => [key, undefined]));
      if (keys === null || keys.size > 1) {
        for (const { key, value } of (await insist(() => api.listKv(this.artifactId))).entries) if (!keys || keys.has(key)) now.set(key, value);
      } else {
        for (const key of keys) {
          const { found, value } = await insist(() => api.getKv(this.artifactId, key));
          if (found) now.set(key, value);
        }
      }
      for (const [key, value] of now) {
        // What the page has changed itself in the meantime is the newest.
        const isOwn = this.known.get(key) !== before.get(key);
        if (isOwn || before.get(key)?.json === (JSON.stringify(value) ?? "")) continue;
        this.learn(key, value);
        for (const listener of this.listeners) listener(key, value);
      }
    }
  }
}

/** Kept for as long as the tab is open: what a page has stored is still on its way when somebody goes elsewhere. */
const storages = new Map<string, SharedStorage>();

export function sharedStorage(artifactId: string): SharedStorage {
  let storage = storages.get(artifactId);
  if (!storage) storages.set(artifactId, (storage = new SharedStorage(artifactId)));
  return storage;
}

/** The server says that an entry has changed. `from` is the tab that did it, if it was one. */
export function onStorageChanged(artifactId: string, key?: string, from?: string): void {
  if (from !== TAB) storages.get(artifactId)?.check(key).catch(() => {});
}
