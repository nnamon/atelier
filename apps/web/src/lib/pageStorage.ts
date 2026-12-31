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
let writtenAt = 0;
async function write(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  if (unwritten.size === 0) return;
  writtenAt = Date.now();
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

async function readLocal(id: string): Promise<Items | null> {
  let keys: IDBRequest<IDBValidKey[]>;
  let values: IDBRequest<string[]>;
  const isRead = await transact("readonly", (store) => {
    const range = IDBKeyRange.bound([id], [id, []]);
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
    const wait = writtenAt + 30 - Date.now();
    if (wait <= 0) void write();
    else timer ??= setTimeout(() => void write(), wait);
    return;
  }
  const text = JSON.stringify([...items]);
  remember("sessionStorage", sessionKey(id), text.length <= MAX_SESSION_CHARS ? text : null);
}
