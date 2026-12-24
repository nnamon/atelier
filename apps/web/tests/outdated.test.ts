import { afterEach, expect, test } from "bun:test";
import { isOutdated } from "../src/lib/outdated.js";

const real = { fetch: globalThis.fetch, document: globalThis.document, sessionStorage: globalThis.sessionStorage };
afterEach(() => void Object.assign(globalThis, real));

/** A tab running `/assets/index-old.js`, and a server that answers `/` with `answer`. */
function openTab(answer: () => Response) {
  const stored = new Map<string, string>();
  Object.assign(globalThis, {
    document: { querySelector: () => ({ getAttribute: () => "/assets/index-old.js" }) },
    sessionStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) },
    fetch: async () => answer(),
  });
}

test("a tab left open during an upgrade reloads, but only once", async () => {
  openTab(() => new Response('<script type="module" src="/assets/index-new.js"></script>'));
  expect(await isOutdated()).toBe(true);
  expect(await isOutdated()).toBe(false);
});

test("a tab does not reload when it is current or the server can't be reached", async () => {
  openTab(() => new Response('<script type="module" src="/assets/index-old.js"></script>'));
  expect(await isOutdated()).toBe(false);
  openTab(() => new Response("Bad gateway", { status: 502 }));
  expect(await isOutdated()).toBe(false);
  openTab(() => {
    throw new TypeError("Failed to fetch");
  });
  expect(await isOutdated()).toBe(false);
});
