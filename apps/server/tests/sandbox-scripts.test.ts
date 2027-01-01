import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Loads part of a page script: from the code `first` to the end of the top-level block that starts with `last`. */
function load(name: string, first: string, last: string, result: string): (globals: Record<string, unknown>) => any {
  const source = readFileSync(join(import.meta.dir, `../src/runtime/${name}.client.js`), "utf8");
  const [start, block] = [source.indexOf(first), source.indexOf(last)];
  if (start < 0 || block < start) throw new Error(`${name}.client.js has no code from ${first} to ${last}`);
  const code = `${source.slice(start, source.indexOf("\n}", block) + 2)}\nreturn ${result};`;
  return (globals) => new Function(...Object.keys(globals), code)(...Object.values(globals));
}

type Listener = (e: FakeEvent) => unknown;

class Target {
  listeners: Array<{ type: string; listener: Listener; capture: boolean }> = [];
  addEventListener(type: string, listener: Listener, capture = false) {
    this.listeners.push({ type, listener, capture });
  }
  removeEventListener(type: string, listener: Listener, capture = false) {
    this.listeners = this.listeners.filter((it) => it.type !== type || it.listener !== listener || it.capture !== capture);
  }
}

class FakeEvent {
  bubbles = true;
  isTrusted = false;
  defaultPrevented = false;
  private isStopped = false;
  private isStoppedImmediately = false;

  constructor(readonly type: string, readonly target: Target, init: { bubbles?: boolean; isTrusted?: boolean } = {}) {
    Object.assign(this, init);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.isStopped = true;
  }
  stopImmediatePropagation() {
    this.isStopped = this.isStoppedImmediately = true;
  }

  /** Calls the listeners in DOM order, and yields after each. */
  *dispatch(window: Target) {
    const path: Array<[Target, boolean]> = [[window, true], [this.target, true], [this.target, false]];
    if (this.bubbles) path.push([window, false]);
    for (const [target, isCapturing] of path) {
      if (this.isStopped) return;
      for (const { type, listener, capture } of [...target.listeners]) {
        if (type !== this.type || capture !== isCapturing) continue;
        listener(this);
        yield;
        if (this.isStoppedImmediately) return;
      }
    }
  }
}

describe("afterPage", () => {
  const loadAfterPage = load("frame", "function afterPage", "function afterPage", "afterPage");

  /** A link with these inline handlers. `done` lists what its events lead to: the planned action or the browser's default one. */
  function page(handlers: Listener[] = [], { type = "click", isPlanned = true } = {}) {
    const [window, link] = [new Target(), new Target()];
    const done: string[] = [];
    const afterPage = loadAfterPage({ window, listen: Target.prototype.addEventListener, Event: FakeEvent });
    afterPage(type, () => (isPlanned ? () => void done.push("action") : undefined));
    for (const handler of handlers) link.addEventListener(type, (e) => void (handler(e) === false && (e.defaultPrevented = true)));
    return {
      window,
      link,
      done,
      /** In a user event, microtasks run after each listener. */
      async byUser() {
        const e = new FakeEvent(type, link, { isTrusted: true });
        for (const _ of e.dispatch(window)) await null;
        if (!e.defaultPrevented) done.push("default");
      },
      /** In a script-dispatched event, microtasks run only after the default action. */
      byScript(init: { bubbles?: boolean; isTrusted?: boolean } = {}) {
        const e = new FakeEvent(type, link, init);
        for (const _ of e.dispatch(window));
        if (!e.defaultPrevented) done.push("default");
      },
    };
  }
  const outcome = async (by: "byUser" | "byScript", ...args: Parameters<typeof page>) => {
    const it = page(...args);
    await it[by]();
    await null;
    return it.done;
  };

  const stop: Listener = (e) => e.stopPropagation();
  const stopImmediately: Listener = (e) => e.stopImmediatePropagation();
  const prevent: Listener = (e) => e.preventDefault();
  const both = (first: Listener, second: Listener): Listener => (e) => void (first(e), second(e));

  for (const by of ["byUser", "byScript"] as const) {
    const source = by === "byUser" ? "a user" : "a script";

    it(`replaces the default action once, even if a handler stops propagation (event from ${source})`, async () => {
      for (const handlers of [[], [stop], [stopImmediately], [both(stop, stopImmediately)], [stop, stop]]) {
        expect(await outcome(by, handlers)).toEqual(["action"]);
        expect(await outcome(by, handlers, { isPlanned: false })).toEqual(["default"]);
      }
    });

    it(`does nothing if a handler prevents the default action (event from ${source})`, async () => {
      for (const handler of [prevent, both(prevent, stop), both(stop, prevent), both(stopImmediately, prevent)]) {
        expect(await outcome(by, [handler])).toEqual([]);
      }
    });
  }

  it("does nothing if an inline handler stops the event and returns false", async () => {
    expect(await outcome("byUser", [(e) => (stop(e), false)])).toEqual([]);
  });

  it("replaces the default action of `requestSubmit()`, whose event is trusted although a script dispatches it", async () => {
    const form = page([stop], { type: "submit" });
    form.byScript({ isTrusted: true });
    await null;
    expect(form.done).toEqual(["action"]);
  });

  it("handles an event that is dispatched from a handler of another one", async () => {
    let isFirst = true;
    const it = page([
      (e) => {
        if (!isFirst) return;
        isFirst = false;
        it.byScript();
        e.preventDefault();
      },
    ]);
    await it.byUser();
    expect(it.done).toEqual(["action"]);
  });

  it("handles events that don't bubble, and removes its listener afterwards", async () => {
    const it = page();
    it.byScript({ bubbles: false });
    expect(it.done).toEqual(["action"]);
    expect([it.link.listeners.length, it.window.listeners.length]).toEqual([0, 1]);
  });
});

describe("history", () => {
  const changes: Array<[state: unknown, url: unknown]> = [];
  const loadHistory = load("frame", 'for (const name of ["pushState"', 'for (const name of ["pushState"', "history");
  /** Like a browser, throws for every URL that differs from the page's in more than the hash. */
  const open = (isAllowed = (url: string) => /^about:srcdoc(#|$)/.test(url)) => {
    changes.length = 0;
    const change = (state: unknown, _title: string, url?: string) => {
      if (url !== undefined && !isAllowed(url)) throw new DOMException("not allowed", "SecurityError");
      changes.push([state, url]);
    };
    return loadHistory({ history: { pushState: change, replaceState: change } });
  };

  it("keeps hash-only URLs and drops all others", () => {
    const history = open();
    history.pushState(1, "", "#part");
    history.replaceState(2, "", "about:srcdoc#part");
    history.pushState(3, "", new URL("about:srcdoc#part"));
    for (const url of ["/other#part", "?page=2", "https://example.com/#part", "", null, undefined]) history.pushState(4, "", url);
    const hash = "about:srcdoc#part";
    expect(changes).toEqual([[1, hash], [2, hash], [3, hash], ...Array.from({ length: 6 }, () => [4, undefined] as [number, undefined])]);
  });

  it("still saves the state if the browser rejects the URL", () => {
    open(() => false).pushState(1, "", "#part");
    expect(changes).toEqual([[1, undefined]]);
  });
});

describe("whatIsMissing", () => {
  const base = "http://atelier.test/a/page";
  const files: Record<string, string> = { "app.js": `data:text/javascript;base64,${btoa('import "https://esm.sh/x"; import "https://"')}` };
  const whatIsMissing = load("bridge", "const needs =", "function whatIsMissing", "whatIsMissing")({
    document: { baseURI: base, addEventListener() {} },
    findFile: (address: string) => (address in files ? { url: files[address] } : null),
    report() {},
  });
  const messageFor = (src: string | null, textContent = "") =>
    whatIsMissing({
      src: src === null ? "" : URL.canParse(src, base) ? new URL(src, base).href : src,
      getAttribute: (name: string) => (name === "src" ? src : null),
      textContent,
    });

  it("names the missing file or site, including for invalid URLs", () => {
    expect(messageFor("lib.js")).toBe("This page needs lib.js, which is not part of this artifact");
    expect(messageFor("http://")).toBe("This page needs http://, which is not part of this artifact");
    expect(messageFor("https://cdn.test/lib.js")).toBe("This page needs cdn.test, which did not answer");
    expect(messageFor("app.js")).toBe("This page needs esm.sh, which did not answer");
    expect(messageFor(null, 'import "https://esm.sh/y"')).toBe("This page needs esm.sh, which did not answer");
  });

  it("returns an empty message if there is no file or site to name", () => {
    for (const src of ["", "data:text/javascript,x", "blob:null/1f"]) expect(messageFor(src)).toBe("");
  });
});

describe("links to files of the artifact", () => {
  it("download embedded files and links with `download`, also for `click()` on a link outside the document", () => {
    const calls: string[] = [];
    class Link {
      declare click: () => void;
      isConnected = false;
      download: string;
      hasAttribute: () => boolean;
      constructor(readonly href: string, download?: string) {
        this.download = download ?? "";
        this.hasAttribute = () => download !== undefined;
      }
    }
    const files: Record<string, string> = { "data.csv": "data:text/csv,a", "photo.png": "/blob/1/photo.png", "page.html": "data:text/html,a" };
    const downloadOf = load("files", "function downloadOf", "HTMLAnchorElement.prototype.click =", "downloadOf")({
      findFile: (address: string) => {
        const found = Object.entries(files).find((file) => file.includes(address));
        return found ? { name: found[0], url: found[1] } : null;
      },
      save: (file: { name: string }, as: string) => calls.push(`save ${file.name} as ${as || file.name}`),
      HTMLAnchorElement: Link,
      nativeClick: () => calls.push("native click"),
      readAttribute(this: Link) {
        return this.href;
      },
      openWindow: (url: string) => calls.push(`open ${url}`),
      window: {},
    });

    const plans = [new Link("data.csv"), new Link("photo.png"), new Link("photo.png", ""), new Link("page.html"), new Link("other")];
    expect(plans.map((link) => typeof downloadOf(link, link.href))).toEqual(["function", "undefined", "function", "undefined", "undefined"]);
    expect(calls).toEqual([]);

    new Link("data.csv", "numbers.csv").click();
    new Link("photo.png").click();
    new Link("https://example.com/").click();
    expect(calls).toEqual(["save data.csv as numbers.csv", "open /blob/1/photo.png", "native click"]);
  });
});
