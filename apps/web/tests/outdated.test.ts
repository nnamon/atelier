import { afterEach, expect, test } from "bun:test";
import { shouldReload } from "../src/lib/outdated.js";
import { PartError } from "../src/lib/parts.js";

const real = {
  fetch: globalThis.fetch,
  document: globalThis.document,
  sessionStorage: globalThis.sessionStorage,
  window: globalThis.window,
};
afterEach(() => void Object.assign(globalThis, real));

/** A tab running `/assets/index-old.js`, and a server that answers `/` with `answer`. */
function openTab(answer: () => Response) {
  const stored = new Map<string, string>();
  Object.assign(globalThis, {
    document: { querySelector: () => ({ getAttribute: () => "/assets/index-old.js" }) },
    sessionStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) },
    fetch: async () => answer(),
    window: new EventTarget(),
  });
}

const OLD_PAGE = '<script type="module" src="/assets/index-old.js"></script>';
const NEW_PAGE = '<script type="module" src="/assets/index-new.js"></script>';
const crash = new TypeError("undefined is not a function");
const missingPart = new PartError("Failed to fetch dynamically imported module");
const neverUnreachable = () => {
  throw new Error("The server was there");
};

test("a tab left open during an upgrade reloads, but only once", async () => {
  openTab(() => new Response(NEW_PAGE));
  expect(await shouldReload(crash, neverUnreachable)).toBe(true);
  expect(await shouldReload(crash, neverUnreachable)).toBe(false);
});

test("a tab does not reload when it is current or the server can't be reached", async () => {
  openTab(() => new Response(OLD_PAGE));
  expect(await shouldReload(crash, neverUnreachable)).toBe(false);
  openTab(() => new Response("Bad gateway", { status: 502 }));
  expect(await shouldReload(crash, neverUnreachable)).toBe(false);
  openTab(() => {
    throw new TypeError("Failed to fetch");
  });
  expect(await shouldReload(crash, neverUnreachable)).toBe(false);
});

test("a tab that could not load part of the app reloads, but only once while the server is there", async () => {
  openTab(() => new Response(OLD_PAGE));
  expect(await shouldReload(missingPart, neverUnreachable)).toBe(true);
  expect(await shouldReload(missingPart, neverUnreachable)).toBe(false);
});

test("a tab that could not load part of the app waits for the server, then reloads", async () => {
  let isUp = false;
  let said = 0;
  openTab(() => {
    if (!isUp) throw new TypeError("Failed to fetch");
    return new Response(OLD_PAGE);
  });
  for (let outage = 1; outage <= 2; outage++) {
    isUp = false;
    const answer = shouldReload(missingPart, () => said++);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(said).toBe(outage);
    isUp = true;
    window.dispatchEvent(new Event("online"));
    expect(await answer).toBe(true);
  }
});
