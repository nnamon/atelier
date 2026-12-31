import { afterEach, expect, test } from "bun:test";
import { onStorageChanged, sharedStorage } from "../src/lib/sharedStorage.js";

const browser = { fetch: globalThis.fetch, window: globalThis.window };
afterEach(() => void Object.assign(globalThis, browser));

const rounds = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** A server that answers each request when told to, in any order. What it stores is up to the order as well. */
function openServer() {
  const stored = new Map<string, unknown>();
  let waiting: Array<{ method: string; key: string; answer: (isReachable?: boolean) => Promise<void> }> = [];
  const requests: string[] = [];
  Object.assign(globalThis, {
    window: new EventTarget(),
    fetch: (url: string, { method = "GET", body }: RequestInit = {}) =>
      new Promise((resolve, reject) => {
        const key = decodeURIComponent(new URL(url, "http://atelier").pathname.split("/kv")[1]!.slice(1));
        requests.push(body ? `${method} ${key}=${JSON.stringify(JSON.parse(String(body)).value)}` : `${method} ${key}`.trim());
        const answer = async (isReachable = true) => {
          waiting = waiting.filter((request) => request.answer !== answer);
          if (!isReachable) reject(new TypeError("Failed to fetch"));
          else {
            if (method === "PUT") stored.set(key, JSON.parse(String(body)).value);
            if (method === "DELETE") stored.delete(key);
            const entries = [...stored].map(([name, value]) => ({ key: name, value }));
            resolve(Response.json(key ? { found: stored.has(key), value: stored.get(key) ?? null } : { entries }));
          }
          // The answer is read in several steps.
          await new Promise((done) => setTimeout(done, 0));
          await rounds();
        };
        waiting.push({ method, key, answer });
      }),
  });
  return {
    stored,
    requests,
    waiting: () => waiting,
    async answerAll() {
      await rounds();
      while (waiting.length > 0) await waiting[0]!.answer();
    },
  };
}

test("the last value stays, however often a page stores something", async () => {
  const server = openServer();
  const storage = sharedStorage("last-value");
  const done = [1, 2, 3, 4, 5].map((value) => storage.set("count", value));
  await server.answerAll();
  await Promise.all(done);
  expect(server.stored.get("count")).toBe(5);
  expect(server.requests.length).toBeLessThan(3);
});

test("a second change waits for the first one, and other entries don't", async () => {
  const server = openServer();
  const storage = sharedStorage("waiting");
  void storage.set("a", 1);
  await rounds();
  void storage.set("a", 2);
  void storage.set("a", 3);
  void storage.set("b", 1);
  await rounds();
  expect(server.requests).toEqual(["PUT a=1", "PUT b=1"]);
  await server.answerAll();
  expect(server.requests).toEqual(["PUT a=1", "PUT b=1", "PUT a=3"]);
});

test("what a page reads includes what it has just stored", async () => {
  const server = openServer();
  const storage = sharedStorage("reading");
  void storage.set("a", 1);
  const one = storage.get("a");
  const all = storage.list();
  await server.answerAll();
  expect(await one).toBe(1);
  expect(await all).toEqual({ a: 1 });
});

test("a change is sent again when the server is back, with what is newest by then", async () => {
  const server = openServer();
  const storage = sharedStorage("outage");
  const done = storage.set("a", 1);
  await rounds();
  await server.waiting()[0]!.answer(false);
  void storage.set("a", 2);
  window.dispatchEvent(new Event("online"));
  await server.answerAll();
  await done;
  expect(server.requests).toEqual(["PUT a=1", "PUT a=2"]);
});

test("a page hears of what others change, but not of its own changes", async () => {
  const server = openServer();
  const storage = sharedStorage("hearing");
  const heard: unknown[] = [];
  const stop = storage.listen((key, value) => heard.push([key, value]));
  void storage.set("a", 1);
  await server.answerAll();
  onStorageChanged("hearing", "a");
  await server.answerAll();
  expect(heard).toEqual([]);

  server.stored.set("a", 2);
  onStorageChanged("hearing", "a");
  await server.answerAll();
  server.stored.delete("a");
  onStorageChanged("hearing", "a");
  await server.answerAll();
  // After a break anything may be different.
  server.stored.set("b", { c: 1 });
  onStorageChanged("hearing");
  await server.answerAll();
  expect(heard).toEqual([["a", 2], ["a", undefined], ["b", { c: 1 }]]);
  stop();
});

test("somebody else's value doesn't replace what the page has stored since", async () => {
  const server = openServer();
  const storage = sharedStorage("meanwhile");
  const heard: unknown[] = [];
  const stop = storage.listen((_key, value) => heard.push(value));
  server.stored.set("a", "theirs");
  onStorageChanged("meanwhile", "a");
  await rounds();
  void storage.set("a", "own");
  await server.answerAll();
  expect(heard).toEqual([]);
  expect(server.stored.get("a")).toBe("own");
  stop();
});
