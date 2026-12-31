import { afterEach, expect, spyOn, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { watchWorkspace } from "../src/lib/watchWorkspace.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function until(isTrue: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !isTrue(); i++) await Bun.sleep(5);
  expect(isTrue()).toBe(true);
}

/** A page with a server that can drop its connections or stop answering. Time runs 50 times faster. */
function openPage({ isBlocked = false } = {}) {
  const page = { changes: 0, connections: 0, isMute: false, open: new Set<ServerWebSocket<unknown>>() };
  const server = Bun.serve({
    port: 0,
    fetch(req, s) {
      if (!isBlocked && req.url.endsWith("/ws/workspace/tab-1") && s.upgrade(req)) return;
      return req.url.endsWith("/api/health") ? Response.json({ ok: true }) : new Response(null, { status: 404 });
    },
    websocket: {
      open(ws) {
        page.connections++;
        page.open.add(ws);
      },
      message(ws) {
        if (!page.isMute) ws.send(JSON.stringify({ type: "pong" }));
      },
      close: (ws) => void page.open.delete(ws),
    },
  });
  const { document, window, location, sessionStorage, localStorage, fetch } = globalThis;
  const real = { document, window, location, sessionStorage, localStorage, fetch };
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.assign(globalThis, {
    document: doc,
    window: new EventTarget(),
    location: { protocol: "http:", host: `localhost:${server.port}` },
    sessionStorage: { getItem: () => "tab-1" },
    localStorage: { getItem: () => null },
    fetch: (path: string, init: RequestInit) => fetch(new URL(path, server.url), init),
  });
  const setRealTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  const start = realNow();
  const clock = spyOn(Date, "now").mockImplementation(() => start + (realNow() - start) * 50);
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => setRealTimeout(run, ms / 50)) as typeof setTimeout);
  const stop = watchWorkspace(() => page.changes++);
  cleanups.push(() => {
    stop();
    timers.mockRestore();
    clock.mockRestore();
    Object.assign(globalThis, real);
    void server.stop(true);
  });
  return Object.assign(page, { stop, comeBack: () => doc.dispatchEvent(new Event("visibilitychange")) });
}

test("a library page hears about changes, and catches up after a lost connection", async () => {
  const page = openPage();
  await until(() => page.open.size === 1);
  expect(page.changes).toBe(0);
  for (const ws of page.open) ws.send(JSON.stringify({ type: "changed" }));
  await until(() => page.changes === 1);

  for (const ws of page.open) ws.close();
  await until(() => page.connections === 2 && page.changes === 2);
});

test("a connection that died while the computer slept is replaced on return, a working one is kept", async () => {
  const page = openPage();
  await until(() => page.open.size === 1);
  page.comeBack();
  await Bun.sleep(150);
  expect(page.connections).toBe(1);
  expect(page.changes).toBe(0);

  page.isMute = true;
  page.comeBack();
  await until(() => page.connections === 2 && page.changes === 1 && page.open.size === 1);
});

test("a library page is up to date now and then where no WebSocket gets through", async () => {
  const page = openPage({ isBlocked: true });
  await until(() => page.changes === 3);
  expect(page.connections).toBe(0);
});

test("a closed page does not reconnect", async () => {
  const page = openPage();
  await until(() => page.open.size === 1);
  page.stop();
  await until(() => page.open.size === 0);
  page.comeBack();
  await Bun.sleep(150);
  expect(page.connections).toBe(1);
});

test("the app never holds an HTTP connection open", async () => {
  // Browsers share 6 of them between all tabs of a site, so a few open tabs would block every other request.
  const src = new URL("../src/", import.meta.url).pathname;
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(src)) {
    expect(`${file}: ${(await Bun.file(src + file).text()).includes("new EventSource(")}`).toBe(`${file}: false`);
  }
});
