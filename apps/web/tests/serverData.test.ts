import { afterEach, expect, spyOn, test } from "bun:test";
import { artifactLoader } from "../src/lib/artifactLoader.js";
import { ApiError } from "../src/lib/api.js";
import { keepLoaded, SIGNED_OUT } from "../src/lib/serverData.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

const rounds = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** A tab whose clock only runs when told to. */
function openTab() {
  const { document, window, fetch } = globalThis;
  const tab = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.assign(globalThis, { document: tab, window: new EventTarget() });
  let now = 0;
  let timers: Array<{ at: number; run: () => void }> = [];
  const clock = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
    const timer = { at: now + ms, run };
    timers.push(timer);
    return timer;
  }) as never);
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((timer: never) => void (timers = timers.filter((t) => t !== timer))) as never);
  cleanups.push(() => {
    clock.mockRestore();
    clear.mockRestore();
    Object.assign(globalThis, { document, window, fetch });
  });
  return {
    hide: () => void (tab.visibilityState = "hidden"),
    async show() {
      tab.visibilityState = "visible";
      tab.dispatchEvent(new Event("visibilitychange"));
      await rounds();
    },
    async pass(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      due.forEach((t) => t.run());
      await rounds();
    },
  };
}

test("a hidden tab loads its first answer at once, and later ones when somebody looks or after a while", async () => {
  const tab = openTab();
  tab.hide();
  let requests = 0;
  const loader = keepLoaded(async () => ++requests, () => {});
  await loader.reload();
  expect(requests).toBe(1);

  for (let i = 0; i < 5; i++) void loader.reload();
  await tab.pass(9_000);
  expect(requests).toBe(1);
  await tab.pass(1_000);
  expect(requests).toBe(2);

  void loader.reload();
  await tab.pass(1_000);
  expect(requests).toBe(2);
  await tab.show();
  expect(requests).toBe(3);
  await loader.reload();
  expect(requests).toBe(4);
});

test("asks to sign in only when there is nothing to show", async () => {
  openTab();
  let asked = 0;
  window.addEventListener(SIGNED_OUT, () => asked++);
  const answers = [new ApiError("Who are you?", 401, "UNAUTHORIZED"), "text", new ApiError("Who are you?", 401, "UNAUTHORIZED")];
  const loader = keepLoaded(async () => {
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  }, () => {});
  const counts: number[] = [];
  while (answers.length > 0) {
    await loader.reload();
    counts.push(asked);
  }
  expect(counts).toEqual([1, 1, 1]);
});

test("an artifact is loaded again without the texts that are still the same", async () => {
  openTab();
  const tagOf = (text: string) => `t${Bun.hash(text).toString(36)}`;
  let files: Record<string, string> = { "index.html": "<p>".repeat(10_000), "a.css": "a", "b.css": "b", "copy.css": "a" };
  const sent: string[][] = [];
  globalThis.fetch = (async (path: string) => {
    const had = new URL(path, "http://atelier.test").searchParams.get("have")?.split(",") ?? [];
    const fileTags = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, tagOf(text)]));
    const missing = Object.entries(files).filter(([name]) => !had.includes(fileTags[name]!));
    sent.push(missing.map(([name]) => name));
    return Response.json({ artifact: { title: "T", files: Object.fromEntries(missing) }, annotations: [], fileTags });
  }) as never;

  const load = artifactLoader("t");
  const steps: Array<[Record<string, string>, string[]]> = [
    [files, ["index.html", "a.css", "b.css", "copy.css"]],
    [files, []],
    [{ ...files, "b.css": "b2" }, ["b.css"]],
    // Renamed, and one is gone.
    [{ "page.html": files["index.html"]!, "a.css": "a" }, []],
    // What it was before a removal is not kept.
    [{ ...files, "a.css": "a" }, ["b.css"]],
    [{ "a.css": "" }, ["a.css"]],
    [{ "a.css": "" }, []],
    [{ constructor: "c" }, ["constructor"]],
    [{ constructor: "c" }, []],
  ];
  for (const [next, expected] of steps) {
    files = next;
    const { artifact } = await load();
    expect(artifact.files).toEqual(next);
    expect(sent.at(-1)).toEqual(expected);
  }
});
