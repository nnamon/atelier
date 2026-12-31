import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp, type AtelierAppContext } from "../../server/src/app.js";
import type { WsClient } from "../../server/src/collab/rooms.js";
import { loadConfig } from "../../server/src/config.js";
import { CollabSession, type CollabState } from "../src/lib/collabSession.js";

/** Time runs this much faster, for the tabs and the server alike. */
const SPEED = 100;
const LATENCY_MS = 40;
/** How long a server takes to notice that the other end of a connection is gone. */
const SERVER_NOTICES_MS = 20_000;

const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, now: Date.now };
const wait = (ms: number) => new Promise<void>((resolve) => real.setTimeout(resolve, ms / SPEED));

/** What tabs of one browser share. */
class FakeStorage {
  private readonly items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key = (i: number) => [...this.items.keys()][i] ?? null;
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => void this.items.set(key, value);
  removeItem = (key: string) => void this.items.delete(key);
}

const page = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage };
const mocks: Array<{ mockRestore(): void }> = [];
beforeAll(() => {
  const start = real.now();
  mocks.push(
    spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => real.setTimeout(run, ms / SPEED)) as never),
    spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms = 0) => real.setInterval(run, ms / SPEED)) as never),
    spyOn(Date, "now").mockImplementation(() => start + (real.now() - start) * SPEED),
    spyOn(console, "error").mockImplementation(() => {})
  );
  Object.assign(globalThis, {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(),
  });
});
afterAll(() => {
  for (const mock of mocks) mock.mockRestore();
  Object.assign(globalThis, page);
});

const cleanups: Array<() => void> = [];
beforeEach(() => void Object.assign(globalThis, { localStorage: new FakeStorage() }));
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

/** A server that can crash, and the network between it and the tabs. */
class World {
  ctx: AtelierAppContext;
  isUp = true;
  readonly wires = new Set<Wire>();
  readonly artifactId: string;
  private dataDir = mkdtempSync(join(tmpdir(), "atelier-session-"));

  constructor(text: string) {
    this.ctx = this.start();
    this.artifactId = this.ctx.repo.createArtifact({
      title: "Notes",
      kind: "markdown",
      content: text,
      visibility: "private",
      authorType: "agent",
      authorLabel: "Agent",
    } as never).id;
  }

  private start(): AtelierAppContext {
    const { dataDir } = this;
    const ctx = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dataDir }));
    cleanups.push(() => {
      ctx.close();
      rmSync(dataDir, { recursive: true, force: true });
    });
    return ctx;
  }

  /** Ends the server, with or without the chance to save, and starts one with what is on its disk. */
  async restart(kind: "crash" | "shutdown", downFor = 0): Promise<void> {
    this.isUp = false;
    if (kind === "shutdown") this.ctx.collab.flushAll();
    const next = `${this.dataDir}+`;
    cpSync(this.dataDir, next, { recursive: true });
    this.dataDir = next;
    for (const wire of [...this.wires]) wire.cut();
    // Without its rooms the old server can do no more than wait for its cleanup.
    this.ctx.collab.evictRoom(this.artifactId);
    if (downFor > 0) await wait(downFor);
    this.ctx = this.start();
    this.isUp = true;
  }

  async agentEdit(change: (text: string) => string): Promise<void> {
    const url = `/api/artifacts/${this.artifactId}`;
    const { artifact } = await (await this.ctx.app.request(url)).json();
    const res = await this.ctx.app.request(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: { "index.md": change(artifact.files["index.md"]) }, authorType: "agent", authorLabel: "Agent" }),
    });
    expect(res.status).toBe(200);
  }

  get savedText(): string {
    return this.ctx.repo.getArtifact(this.artifactId)!.files["index.md"]!;
  }
}

let clients = 0;

/** One connection. It can end, or go dead: then nothing gets through and nobody is told. */
class Wire {
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  isDead = false;
  private client: WsClient | null = null;

  constructor(
    private readonly world: World,
    private readonly tab: Tab
  ) {
    world.wires.add(this);
    this.later(() => {
      if (this.readyState !== 0 || tab.blocked === "swallowed") return;
      if (!world.isUp || tab.isOffline || tab.blocked) return this.cut();
      this.readyState = 1;
      this.onopen?.();
      const { collab } = world.ctx;
      this.client = {
        id: `client_${++clients}`,
        artifactId: world.artifactId,
        send: (data) => this.later(() => this.readyState === 1 && this.onmessage?.({ data })),
        close: () => this.later(() => this.cut()),
      };
      if (!collab.join(this.client)) this.cut();
    });
  }

  private later(deliver: () => void): void {
    setTimeout(() => {
      if (!this.isDead) deliver();
    }, LATENCY_MS);
  }

  send(data: string): void {
    const { collab } = this.world.ctx;
    this.tab.sent += data.length;
    this.later(() => this.client && this.readyState === 1 && collab.handleClientMessage(this.client, data));
  }

  /** The tab ends the connection. What it sent before still arrives. */
  close(): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.later(() => this.cut());
  }

  cut(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.world.wires.delete(this);
    const { client, world } = this;
    if (client) {
      const { collab } = world.ctx;
      if (this.isDead) setTimeout(() => collab.leave(client), SERVER_NOTICES_MS);
      else collab.leave(client);
    }
    this.onclose?.();
  }
}

class Tab {
  state!: CollabState;
  sent = 0;
  isOffline = false;
  events = 0;
  catchUps = 0;
  obstacle: "signed-out" | "trashed" | null = null;
  probes = 0;
  readonly wires: Wire[] = [];
  readonly session: CollabSession;

  constructor(
    readonly world: World,
    name = "Ada",
    /** What a proxy does with WebSockets. Requests get through. */
    public blocked: "refused" | "swallowed" | null = null
  ) {
    this.session = new CollabSession({
      artifactId: world.artifactId,
      presence: { actorId: name, label: name, color: "#2563EB", activeView: "code" },
      openSocket: () => {
        const wire = new Wire(world, this);
        this.wires.push(wire);
        return wire as unknown as WebSocket;
      },
      onState: (state) => (this.state = state),
      onArtifactEvent: () => this.events++,
      onCatchUp: () => this.catchUps++,
      probe: async () => {
        this.probes++;
        return this.obstacle ?? (world.isUp && !this.isOffline ? "ready" : "unreachable");
      },
    });
    cleanups.push(() => this.close());
  }

  isClosed = false;
  close(): void {
    if (!this.isClosed) this.session.close();
    this.isClosed = true;
  }

  get wire(): Wire {
    return this.wires.at(-1)!;
  }

  get text(): string {
    return this.state.files?.["index.md"] ?? "";
  }

  insertAt(at: number, text: string): void {
    this.session.getText("index.md")!.insert(at, text);
  }

  type(marker: string, text: string): void {
    const at = this.text.indexOf(marker);
    expect(at).toBeGreaterThanOrEqual(0);
    this.insertAt(at + marker.length, text);
  }
}

async function until(isTrue: () => boolean, ms = 120_000): Promise<void> {
  for (let i = 0; i < ms / 100 && !isTrue(); i++) await wait(100);
  expect(isTrue()).toBe(true);
}

const isSettled = (...tabs: Tab[]) => tabs.every((t) => t.state.isConnected && !t.state.hasUnsaved && !t.state.hasUnsent);

test("typing is sent, confirmed and saved, and others see it", async () => {
  const world = new World("One\n");
  const [ada, grace] = [new Tab(world), new Tab(world, "Grace")];
  await until(() => ada.text === "One\n" && grace.text === "One\n");
  expect(ada.state.hasUnsaved).toBe(false);
  ada.type("One", "!");
  expect(ada.text).toBe("One!\n");
  expect(ada.state.hasUnsaved).toBe(true);
  await until(() => grace.text === "One!\n");
  await until(() => isSettled(ada, grace));
  expect(world.savedText).toBe("One!\n");
  await until(() => localStorage.length === 0);
});

test("a connection that dies without a word costs nothing", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.wire.isDead = true;
  tab.type("One", " typed");
  await wait(2_000);
  tab.type("typed", " and more");
  expect(tab.state.hasUnsent).toBe(true);
  await until(() => isSettled(tab));
  expect(world.savedText).toBe("One typed and more\n");
});

test("someone who never stops typing on a dead connection is reconnected too", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.wire.isDead = true;
  for (let i = 0; i < 100 && tab.wires.length === 1; i++) {
    tab.type("One", "x");
    await wait(300);
  }
  expect(tab.wires.length).toBeGreaterThan(1);
  await until(() => isSettled(tab));
  expect(world.savedText).toBe(tab.text);
});

test("a long time offline keeps the text, says so, and catches up", async () => {
  const world = new World("One\nTwo\n");
  const [ada, grace] = [new Tab(world), new Tab(world, "Grace")];
  await until(() => isSettled(ada, grace));
  ada.isOffline = true;
  ada.wire.cut();
  await until(() => !ada.state.isConnected);
  expect(ada.state.trouble).toBeNull();
  ada.type("One", " offline");
  await until(() => ada.state.trouble?.kind === "offline");
  grace.type("Two", " online");
  await wait(180_000);
  // Firefox holds back sockets after failed ones, so there must not be many of those.
  expect(ada.probes).toBeGreaterThan(10);
  expect(ada.wires.length).toBeLessThanOrEqual(3);
  expect(ada.text).toBe("One offline\nTwo\n");
  expect(ada.state.hasUnsent).toBe(true);

  ada.isOffline = false;
  await until(() => isSettled(ada, grace));
  expect(ada.state.trouble).toBeNull();
  expect(ada.text).toBe("One offline\nTwo online\n");
  expect(grace.text).toBe(ada.text);
  expect(world.savedText).toBe(ada.text);
});

test("a short interruption is not worth a word", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  const troubles: unknown[] = [];
  tab.wire.cut();
  for (let i = 0; i < 40; i++) {
    if (tab.state.trouble) troubles.push(tab.state.trouble);
    await wait(100);
  }
  expect(tab.state.isConnected).toBe(true);
  expect(troubles).toEqual([]);
});

test("text the server had confirmed but not saved survives its crash", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.type("One", " typed");
  await wait(1_000);
  expect(tab.state.hasUnsent).toBe(false);
  expect(world.savedText).toBe("One\n");
  await world.restart("crash", 5_000);
  await until(() => isSettled(tab));
  expect(world.savedText).toBe("One typed\n");
});

test("unsaved text comes back when the tab closed before it could be sent", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.isOffline = true;
  tab.wire.cut();
  tab.type("One", " typed");
  tab.close();
  expect(localStorage.length).toBe(1);

  const next = new Tab(world);
  await until(() => next.text === "One typed\n");
  await until(() => isSettled(next));
  expect(world.savedText).toBe("One typed\n");
  await until(() => localStorage.length === 0);
});

test("a tab that crashes in the middle of a word loses nothing", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.isOffline = true;
  tab.wire.cut();
  localStorage.setItem(`atelier_unsent:${world.artifactId}:0`, "unreadable");
  tab.type("One", " ty");

  const next = new Tab(world);
  await until(() => next.text === "One ty\n");
  await until(() => isSettled(next));
  expect(world.savedText).toBe("One ty\n");
});

test("a tab that is still open takes over what a closing one could not send", async () => {
  const world = new World("One\n");
  const [ada, grace] = [new Tab(world), new Tab(world, "Grace")];
  await until(() => isSettled(ada, grace));
  for (const tab of [ada, grace]) {
    tab.isOffline = true;
    tab.wire.cut();
  }
  ada.type("One", " typed");
  ada.close();
  const key = localStorage.key(0)!;
  window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: localStorage.getItem(key) }));
  expect(grace.text).toBe("One typed\n");
  grace.isOffline = false;
  await until(() => isSettled(grace));
  expect(world.savedText).toBe("One typed\n");
  await until(() => localStorage.length === 0);
});

test("with another document, unsaved text is merged into it", async () => {
  const world = new World("One\nTwo\nThree\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.type("Three", " first");
  await until(() => isSettled(tab));
  const { generation } = tab.state;
  tab.isOffline = true;
  tab.wire.cut();
  tab.type("Three", " typed");
  // As after a restored backup: the text is there, the document is not.
  await wait(70_000);
  world.ctx.repo.collabDocs.remove(world.artifactId);
  await world.agentEdit((text) => text.replace("One", "One, by the agent"));
  tab.isOffline = false;
  await until(() => isSettled(tab));
  expect(tab.state.generation).toBe(generation + 1);
  expect(tab.text).toBe("One, by the agent\nTwo\nThree typed first\n");
  expect(world.savedText).toBe(tab.text);
  tab.type("Two", "!");
  await until(() => isSettled(tab));
  expect(world.savedText).toContain("Two!\n");
});

test("a server that can't save says why, and what was typed is saved once it can", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  const full = spyOn(world.ctx.repo, "updateArtifact").mockImplementation(() => {
    throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
  });
  tab.type("One", " typed");
  await until(() => tab.state.trouble?.kind === "not-saved");
  expect(tab.state.trouble).toEqual({ kind: "not-saved", reason: "the disk is full" });
  expect(tab.state.hasUnsaved).toBe(true);
  full.mockRestore();
  await until(() => isSettled(tab));
  expect(tab.state.trouble).toBeNull();
  expect(world.savedText).toBe("One typed\n");
});

test("being signed out is told apart from being offline", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  tab.isOffline = true;
  tab.obstacle = "signed-out";
  tab.wire.cut();
  await until(() => tab.state.trouble?.kind === "signed-out");
  tab.obstacle = null;
  tab.isOffline = false;
  await until(() => tab.state.trouble === null && tab.state.isConnected);
});

test("where no WebSocket gets through, the page says so, looks for changes, and connects once it can", async () => {
  const world = new World("One\n");
  const tabs = [new Tab(world, "Ada", "refused"), new Tab(world, "Grace", "swallowed")];
  await until(() => tabs.every((tab) => tab.state.trouble?.kind === "blocked"), 60_000);
  const before = tabs.map((tab) => tab.catchUps);
  await wait(60_000);
  for (const [i, tab] of tabs.entries()) expect(tab.catchUps - before[i]!).toBeGreaterThanOrEqual(3);
  for (const tab of tabs) tab.blocked = null;
  await until(() => isSettled(...tabs));
  expect(tabs.map((tab) => tab.state.trouble)).toEqual([null, null]);
});

test("a paste of several megabytes arrives", async () => {
  const world = new World("One\n");
  const tab = new Tab(world);
  await until(() => tab.state.isConnected);
  const paste = "All work and no play. ".repeat(150_000);
  tab.type("One", paste);
  await until(() => isSettled(tab));
  expect(world.savedText === `One${paste}\n`).toBe(true);
});

/** A small random number generator, so that a failing run can be repeated. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

async function storm(seed: number): Promise<void> {
  const random = randomFrom(seed);
  const original = Array.from({ length: 30 }, (_, i) => `Line ${i} of the document.`).join("\n");
  const world = new World(original);
  const names = ["Ada", "Grace", "Linus"];
  const tabs = names.map((name) => new Tab(world, name));
  await until(() => tabs.every((t) => t.state.isConnected));
  const typed: string[] = [];
  const log: string[] = [];
  let agentEdits = 0;
  let restarting: Promise<void> | null = null;

  for (let step = 0; step < 150; step++) {
    const at = random(tabs.length);
    const tab = tabs[at]!;
    const dice = random(100);
    if (dice < 60) {
      if (tab.state.files) {
        const word = `<${seed}.${typed.length}>`;
        typed.push(word);
        // Not inside another word, or that one could not be found again.
        const places = [...tab.text.matchAll(/(?<![<\d.])(?=[ \n]|$)/g)].map((m) => m.index);
        const place = places[random(places.length)]!;
        tab.insertAt(place, word);
        log.push(`${names[at]} types ${word} at ${place}`);
      }
    } else if (dice < 70) {
      if (world.isUp) {
        const line = random(30);
        const edit = ++agentEdits;
        log.push(`agent edits line ${line}`);
        await world.agentEdit((text) => text.replace(`Line ${line} `, `Line ${line} [a${edit}] `));
      }
    } else if (dice < 77) {
      log.push(`${names[at]} is cut off`);
      tab.wire.cut();
    } else if (dice < 84) {
      log.push(`${names[at]}'s connection dies`);
      tab.wire.isDead = true;
    } else if (dice < 90) {
      tab.isOffline = !tab.isOffline;
      log.push(`${names[at]} is ${tab.isOffline ? "offline" : "online"}`);
      if (tab.isOffline) tab.wire.cut();
      else window.dispatchEvent(new Event("online"));
    } else if (dice < 94) {
      log.push(`${names[at]} closes the tab and opens another`);
      tab.close();
      tabs[at] = new Tab(world, names[at]);
    } else if (world.isUp) {
      const kind = random(2) ? "crash" : "shutdown";
      const downFor = random(3) * 4_000;
      log.push(`server ${kind}, down for ${downFor} ms`);
      restarting = world.restart(kind, downFor);
      if (random(2)) await restarting;
    }
    await wait(random(10) === 0 ? random(90_000) : random(3_000));
  }

  await restarting;
  for (const tab of tabs) tab.isOffline = false;
  window.dispatchEvent(new Event("online"));
  await until(() => isSettled(...tabs), 300_000);
  // The last thing said may still be on its way.
  await wait(1_000);
  await until(() => isSettled(...tabs) && tabs.every((t) => t.text === world.savedText));

  const text = world.savedText;
  const wrong = typed.filter((word) => text.split(word).length !== 2);
  const rest = text.replace(/<[\d.]+>/g, "").replace(/\[a\d+\] /g, "");
  if (wrong.length > 0 || rest !== original) {
    throw new Error(`Seed ${seed}. Lost or repeated: ${wrong.join(" ") || "nothing typed"}\n${log.join("\n")}\n${text}`);
  }
}

test("whatever happens to tabs, connections and the server, every word typed is there once", async () => {
  // To try many more: STORM=100 bun test collabSession
  const first = Number(process.env.STORM ?? 1);
  await Promise.all([0, 1, 2, 3, 4, 5].map((i) => storm(first + i)));
}, 60_000);
