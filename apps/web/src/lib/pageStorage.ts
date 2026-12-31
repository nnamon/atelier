import type { SandboxState } from "@atelier/shared";
import { recall, remember } from "./storage.js";

/**
 * What artifacts keep in their `localStorage` and `sessionStorage`. The sandbox gives them neither, so this browser
 * keeps it for them. `localStorage` goes to a database of its own: the studio's holds text that isn't saved yet, and no
 * artifact may fill that up.
 */
type Area = "local" | "session";
type Items = Map<string, string>;

const STORE = "items";
/** `sessionStorage` is shared with the studio, so what is larger than this only lasts until a reload. */
const MAX_SESSION_CHARS = 500_000;
const sessionKey = (id: string) => `atelier_page_session:${id}`;

const pages = new Map<string, Record<Area, Items>>();
/** Entries on their way to the database. Null means removed. */
const unwritten = new Map<string, { id: string; key: string; value: string | null }>();

let opened: IDBDatabase | null = null;
let opening: Promise<IDBDatabase | null> | null = null;
/** Null where the browser has no database to offer, as in some private windows. */
function database(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open("atelier-pages", 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve((opened = request.result));
      request.onerror = request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function transact(mode: IDBTransactionMode, run: (store: IDBObjectStore) => void): Promise<boolean> {
  // A tab that is closing has no time to wait.
  const db = opened ?? (await database());
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(STORE, mode);
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = transaction.onerror = () => resolve(false);
      run(transaction.objectStore(STORE));
      // Or else it would be undone when the tab closes.
      transaction.commit();
    } catch {
      resolve(false);
    }
  });
}

let timer: ReturnType<typeof setTimeout> | null = null;
let writtenAt = -Infinity;
async function write(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  if (unwritten.size === 0) return;
  writtenAt = performance.now();
  const changes = [...unwritten.values()];
  unwritten.clear();
  await transact("readwrite", (store) => {
    for (const { id, key, value } of changes) {
      if (value === null) store.delete([id, key]);
      else store.put(value, [id, key]);
    }
  });
}
window.addEventListener("pagehide", () => void write());

/** All that is kept for a page, or one entry of it. Null where there is no database. */
async function readLocal(id: string, key?: string): Promise<Items | null> {
  let keys: IDBRequest<IDBValidKey[]>;
  let values: IDBRequest<string[]>;
  const isRead = await transact("readonly", (store) => {
    const range = key === undefined ? IDBKeyRange.bound([id], [id, []]) : IDBKeyRange.only([id, key]);
    keys = store.getAllKeys(range);
    values = store.getAll(range);
  });
  if (!isRead) return null;
  return new Map(keys!.result.map((key, i) => [(key as string[])[1]!, values!.result[i]!]));
}

function readSession(id: string): Items {
  try {
    return new Map(JSON.parse(recall("sessionStorage", sessionKey(id)) ?? "[]"));
  } catch {
    return new Map();
  }
}

export async function loadPageStorage(id: string): Promise<Pick<SandboxState, "local" | "session">> {
  await write();
  // Another tab may have changed it.
  const local = (await readLocal(id)) ?? pages.get(id)?.local ?? new Map();
  const session = pages.get(id)?.session ?? readSession(id);
  pages.set(id, { local, session });
  return { local: [...local], session: [...session] };
}

export function changePageStorage(id: string, area: Area, changes: Array<[key: string, value: string | null]>): void {
  const items = pages.get(id)?.[area];
  if (!items) return;
  for (const [key, value] of changes) {
    if (value === null) items.delete(key);
    else items.set(key, value);
    if (area === "local") unwritten.set(JSON.stringify([id, key]), { id, key, value });
  }
  if (area === "local") {
    // Soon, because the tab may be about to close. Some pages store something with every frame they draw.
    const wait = writtenAt + 30 - performance.now();
    if (wait <= 0) void write();
    else timer ??= setTimeout(() => void write(), wait);
    return;
  }
  const text = JSON.stringify([...items]);
  remember("sessionStorage", sessionKey(id), text.length <= MAX_SESSION_CHARS ? text : null);
}

/** As much as the server takes. */
const MAX_KV_BYTES = 512 * 1024;
/** Where the browser stores nothing, what visitors' pages keep lasts until the tab closes. */
const unstored = new Map<string, Items>();
const movedKv = new Map<string, Promise<void>>();

/** Up to version 0.8 it was in the studio's `localStorage`. */
async function moveKv(id: string, publicSlug: string): Promise<void> {
  try {
    const prefix = `atelier_pub_kv_${publicSlug}_`;
    const old = Object.keys(localStorage).filter((name) => name.startsWith(prefix));
    if (old.length === 0) return;
    const isMoved = await transact("readwrite", (store) => {
      for (const name of old) store.put(localStorage.getItem(name), [id, name.slice(prefix.length)]);
    });
    if (isMoved) for (const name of old) localStorage.removeItem(name);
  } catch {
    // It is blocked, so there is nothing to move.
  }
}

/** `atelier.storage` on a shared page: every visitor has their own, in their browser. */
export async function answerVisitorKv(
  op: "get" | "set" | "delete" | "list",
  artifactId: string,
  publicSlug: string,
  key: string,
  value: unknown
): Promise<unknown> {
  const id = `kv:${artifactId}`;
  if (!movedKv.has(id)) movedKv.set(id, moveKv(id, publicSlug));
  await movedKv.get(id);

  if (op === "get" || op === "list") {
    const items = (await readLocal(id, op === "get" ? key : undefined)) ?? unstored.get(id) ?? new Map<string, string>();
    if (op === "list") return Object.fromEntries([...items].map(([name, text]) => [name, JSON.parse(text)]));
    const text = items.get(key);
    return text === undefined ? undefined : JSON.parse(text);
  }

  const text = op === "set" ? JSON.stringify(value) : null;
  if (text !== null && new Blob([text]).size > MAX_KV_BYTES) throw new Error("KV value exceeds 512KB limit");
  const isStored = await transact("readwrite", (store) => (text === null ? store.delete([id, key]) : store.put(text, [id, key])));
  if (isStored) return true;
  if (opened) throw new Error("This browser has no room to store that");
  const items = unstored.get(id) ?? new Map<string, string>();
  unstored.set(id, items);
  if (text === null) items.delete(key);
  else items.set(key, text);
  return true;
}
