import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import type { ClientWsMessage, ServerWsMessage } from "@atelier/shared";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import type { WsClient } from "../src/collab/rooms.js";
import { loadConfig } from "../src/config.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function open(dataDir = mkdtempSync(join(tmpdir(), "atelier-collab-"))): AtelierAppContext & { dataDir: string } {
  const ctx = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dataDir }));
  cleanups.push(() => {
    ctx.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return Object.assign(ctx, { dataDir });
}

/** The server after a crash: only what reached the disk is left. */
function crash(ctx: { dataDir: string }) {
  const dataDir = `${ctx.dataDir}-again`;
  cpSync(ctx.dataDir, dataDir, { recursive: true });
  return open(dataDir);
}

const make = (ctx: AtelierAppContext, content: string) =>
  ctx.repo.createArtifact({
    title: "Notes",
    kind: "markdown",
    content,
    visibility: "private",
    authorType: "agent",
    authorLabel: "Agent",
  } as never).id;

/** Replaces the document the way an agent does. */
async function rewrite(ctx: AtelierAppContext, id: string, change: (text: string) => string): Promise<void> {
  const { artifact } = await (await ctx.app.request(`/api/artifacts/${id}`)).json();
  const res = await ctx.app.request(`/api/artifacts/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ files: { "index.md": change(artifact.files["index.md"]) }, authorType: "agent", authorLabel: "Agent" }),
  });
  expect(res.status).toBe(200);
}

const saved = (ctx: AtelierAppContext, id: string) => ctx.repo.getArtifact(id)!;
const savedText = (ctx: AtelierAppContext, id: string) => saved(ctx, id).files["index.md"];

/** Replaces `setTimeout`. Timers run only when the returned function is called. */
function holdTimers() {
  let timers: Array<{ ms: number; run: () => void }> = [];
  const set = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
    const timer = { ms, run };
    timers.push(timer);
    return timer;
  }) as never);
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((timer: never) => void (timers = timers.filter((it) => it !== timer))) as never);
  cleanups.push(() => (set.mockRestore(), clear.mockRestore()));
  /** Runs the timers with a delay of up to `ms`. */
  return (ms: number) => {
    const due = timers.filter((it) => it.ms <= ms);
    timers = timers.filter((it) => it.ms > ms);
    due.forEach(({ run }) => run());
  };
}

let tabs = 0;

/** A browser tab reduced to its document, what the server sent, and typing. */
class Tab {
  readonly doc = new Y.Doc();
  readonly received: ServerWsMessage[] = [];
  epoch = "";
  isSlow = false;
  isClosed = false;
  private seq = 0;
  private readonly client: WsClient;

  constructor(
    private ctx: AtelierAppContext,
    artifactId: string,
    name?: string
  ) {
    this.client = {
      id: `tab_${++tabs}`,
      artifactId,
      send: (data) => this.receive(JSON.parse(data)),
      isBehind: () => this.isSlow,
      close: () => void (this.isClosed = true),
    };
    expect(ctx.collab.join(this.client)).toBe(true);
    if (name) this.send({ type: "presence_update", actor: { actorId: "x", label: name, color: "#2563EB", activeView: "code" } });
  }

  private receive(message: ServerWsMessage): void {
    this.received.push(message);
    if (message.type === "init") {
      this.epoch = message.roomEpoch;
      Y.applyUpdate(this.doc, Buffer.from(message.yjsStateBase64, "base64"));
    } else if (message.type === "yjs_update") {
      Y.applyUpdate(this.doc, Buffer.from(message.updateBase64, "base64"));
    }
  }

  send(message: ClientWsMessage): void {
    this.ctx.collab.handleClientMessage(this.client, JSON.stringify(message));
  }

  sendUpdate(update: Uint8Array): number {
    this.send({ type: "yjs_update", roomEpoch: this.epoch, seq: ++this.seq, updateBase64: Buffer.from(update).toString("base64") });
    return this.seq;
  }

  /** Inserts `text` after `marker` without telling the server. Returns the update. */
  write(marker: string, text: string): Uint8Array {
    const before = Y.encodeStateVector(this.doc);
    this.file.insert(this.text.indexOf(marker) + marker.length, text);
    return Y.encodeStateAsUpdate(this.doc, before);
  }

  type(marker: string, text: string): number {
    return this.sendUpdate(this.write(marker, text));
  }

  /** What a tab does after a break: connect again and send whatever the server may be missing. */
  comeBack(ctx: AtelierAppContext, artifactId: string): Tab {
    const next = new Tab(ctx, artifactId);
    Y.applyUpdate(next.doc, Y.encodeStateAsUpdate(this.doc));
    next.sendUpdate(Y.encodeStateAsUpdate(this.doc));
    return next;
  }

  leave(): void {
    this.ctx.collab.leave(this.client);
  }

  catchUp(): void {
    this.isSlow = false;
    this.ctx.collab.catchUp(this.client);
  }

  get file(): Y.Text {
    return this.doc.getMap<Y.Text>("files").get("index.md")!;
  }

  get text(): string {
    return this.file.toString();
  }

  last<T extends ServerWsMessage["type"]>(type: T): Extract<ServerWsMessage, { type: T }> | undefined {
    return this.received.filter((m) => m.type === type).at(-1) as never;
  }
}

describe("what is typed", () => {
  test("is confirmed at once and reported as saved once it is a version", () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const tab = new Tab(ctx, id);
    expect(tab.last("init")).toMatchObject({ isSaved: true, latestVersion: 1 });

    const seq = tab.type("One", "!");
    expect(tab.last("yjs_ack")).toEqual({ type: "yjs_ack", seq });
    expect(tab.last("save_state")).toEqual({ type: "save_state", isSaved: false });
    expect(new Tab(ctx, id).last("init")).toMatchObject({ isSaved: false });

    ctx.collab.flushAll();
    expect(tab.last("save_state")).toEqual({ type: "save_state", isSaved: true });
    expect(savedText(ctx, id)).toBe("One!\n");
  });

  test("is kept however much it is", () => {
    const ctx = open();
    const id = make(ctx, "Start\n");
    const tab = new Tab(ctx, id);
    const paste = "x".repeat(5_000_000);
    tab.type("Start", paste);
    ctx.collab.flushAll();
    expect(savedText(ctx, id) === `Start${paste}\n`).toBe(true);
    expect(tab.text.length).toBe(paste.length + 6);
  });

  test("carries the name of whoever typed it", () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const ada = new Tab(ctx, id, "Ada");
    new Tab(ctx, id, "Grace");
    ada.type("One", "!");
    ctx.collab.flushAll();
    expect(saved(ctx, id).revisions[0]).toMatchObject({ version: 2, authorLabel: "Ada", authorType: "human" });
  });

  test("stays put while an agent changes both ends of a long document", async () => {
    const ctx = open();
    const lines = Array.from({ length: 3_000 }, (_, i) => `Line ${i} says something of its own.`);
    const id = make(ctx, lines.join("\n"));
    const tab = new Tab(ctx, id);
    tab.type("Line 1500 says", " (typed here)");
    const cursor = Y.createRelativePositionFromTypeIndex(tab.file, tab.text.indexOf(" (typed here)") + 13);

    await rewrite(ctx, id, (text) => text.replace("Line 1 says", "Line one says").replace("Line 2998 says", "Line 2998 now says"));
    expect(tab.text).toContain("Line one says something");
    expect(tab.text).toContain("Line 2998 now says something");
    expect(tab.text).toContain("Line 1500 says (typed here) something");
    const { index } = Y.createAbsolutePositionFromRelativePosition(cursor, tab.doc)!;
    expect(tab.text.slice(0, index)).toEndWith("Line 1500 says (typed here)");
  });

  test("is safe from an agent with an older copy before it is saved", async () => {
    const ctx = open();
    const id = make(ctx, "One\n\nTwo\n");
    const tab = new Tab(ctx, id);
    tab.type("One", " and a half");
    const res = await ctx.app.request(`/api/artifacts/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "One\n\nTwo and an end\n" }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('"One and a half"');
    expect(tab.text).toBe("One and a half\n\nTwo\n");
    expect(savedText(ctx, id)).toBe(tab.text);
  });

  test("lands in the right place in a file with Windows line ends", async () => {
    const ctx = open();
    const id = make(ctx, "\ufeffOne\r\nTwo\r\nThree\r\n");
    const tab = new Tab(ctx, id);
    expect(tab.text).toBe("One\nTwo\nThree\n");
    const res = await ctx.app.request(`/api/artifacts/${id}/patch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ edits: [{ oldStr: "One\r\nTwo", newStr: "One\r\nTwo and a half" }] }),
    });
    expect(res.status).toBe(200);
    expect(tab.text).toBe("One\nTwo and a half\nThree\n");
  });
});

describe("a lost connection", () => {
  test("costs nothing when the server crashes before saving", () => {
    const before = open();
    const id = make(before, "One\nTwo\n");
    const tab = new Tab(before, id);
    tab.type("One", " typed");
    const after = crash(before);
    expect(savedText(after, id)).toBe("One\nTwo\n");

    const back = tab.comeBack(after, id);
    expect(back.epoch).toBe(tab.epoch);
    after.collab.flushAll();
    expect(savedText(after, id)).toBe("One typed\nTwo\n");
    expect(back.text).toBe("One typed\nTwo\n");
  });

  test("does not repeat or undo what others did in the meantime", async () => {
    const before = open();
    const id = make(before, "One\nTwo\nThree\n");
    const tab = new Tab(before, id);
    tab.type("One", " typed");
    before.collab.flushAll();
    tab.leave();
    tab.write("Three", " offline");
    // Nobody has the artifact open after this restart when the agent changes it.
    const after = crash(before);
    await rewrite(after, id, (text) => text.replace("Two", "Two, by the agent"));

    const back = tab.comeBack(after, id);
    after.collab.flushAll();
    expect(back.text).toBe("One typed\nTwo, by the agent\nThree offline\n");
    expect(savedText(after, id)).toBe(back.text);
  });

  test("makes no version when the tab has nothing new", () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const tab = new Tab(ctx, id);
    tab.leave();
    tab.comeBack(ctx, id);
    ctx.collab.flushAll();
    expect(saved(ctx, id).latestVersion).toBe(1);
  });

  test("is noticed when only part of the typing arrived", () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const tab = new Tab(ctx, id);
    tab.write("One", " lost");
    const seq = tab.type("lost", " arrives");
    expect(tab.last("yjs_ack")).toBeUndefined();
    expect(tab.received.filter((m) => m.type === "init")).toHaveLength(2);

    expect(tab.sendUpdate(Y.encodeStateAsUpdate(tab.doc))).toBe(seq + 1);
    expect(tab.last("yjs_ack")).toEqual({ type: "yjs_ack", seq: seq + 1 });
    ctx.collab.flushAll();
    expect(savedText(ctx, id)).toBe("One lost arrives\n");
  });

  test("so slow that updates pile up ends with one that has them all", async () => {
    const ctx = open();
    const id = make(ctx, "One\nTwo\n");
    const slow = new Tab(ctx, id);
    const fast = new Tab(ctx, id);
    fast.type("One", " a");
    slow.isSlow = true;
    for (const letter of "bcdef") fast.type("One", ` ${letter}`);
    await rewrite(ctx, id, (text) => text.replace("Two", "Three"));
    expect(slow.text).toBe("One a\nTwo\n");
    const updates = slow.received.filter((m) => m.type === "yjs_update").length;

    slow.catchUp();
    expect(slow.text).toBe(fast.text);
    expect(slow.text).toBe("One f e d c b a\nThree\n");
    expect(slow.received.filter((m) => m.type === "yjs_update")).toHaveLength(updates + 1);
  });
});

describe("a disk that can't be written", () => {
  test("is reported to everyone who has the artifact open, until saving works again", () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const tab = new Tab(ctx, id);
    const full = spyOn(ctx.repo, "updateArtifact").mockImplementation(() => {
      throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    });
    tab.type("One", " more");
    ctx.collab.flushAll();
    expect(tab.last("save_state")).toEqual({ type: "save_state", isSaved: false, error: "the disk is full" });
    expect(new Tab(ctx, id).last("init")).toMatchObject({ isSaved: false, error: "the disk is full" });

    full.mockRestore();
    ctx.collab.flushAll();
    expect(tab.last("save_state")).toEqual({ type: "save_state", isSaved: true });
    expect(savedText(ctx, id)).toBe("One more\n");
  });

  test("is retried until there is space, and the live document stays open until then", () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const run = holdTimers();
    spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => (console.error as never as ReturnType<typeof spyOn>).mockRestore());
    const full = spyOn(ctx.repo, "updateArtifact").mockImplementation(() => {
      throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    });
    const tab = new Tab(ctx, id);
    tab.type("One", " more");
    for (let i = 1; i <= 20; i++) {
      run(4_000);
      expect(full).toHaveBeenCalledTimes(i);
    }
    tab.leave();
    run(60_000);
    expect(ctx.collab.getLiveFiles(id)).toEqual({ "index.md": "One more\n" });

    full.mockRestore();
    run(4_000);
    expect(savedText(ctx, id)).toBe("One more\n");
    run(60_000);
    expect(ctx.collab.getLiveFiles(id)).toBeNull();
  });

  test("gives a plain answer to requests", async () => {
    const ctx = open();
    const id = make(ctx, "One\n");
    const full = Object.assign(new Error("ENOSPC: no space left on device, write '/data/blobs/1f.tmp'"), { code: "ENOSPC" });
    const mocks = [spyOn(ctx.repo, "updateArtifact"), spyOn(ctx.repo, "setKv")].map((m) =>
      (m as ReturnType<typeof spyOn>).mockImplementation((() => {
        throw full;
      }) as never)
    );
    const send = (path: string, method: string, body: unknown) =>
      ctx.app.request(`/api/artifacts/${id}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const res of [await send("", "PATCH", { title: "Other" }), await send("/kv/a", "PUT", { value: 1 })]) {
      expect(res.status).toBe(507);
      expect(await res.json()).toEqual({ error: "Could not save: the disk is full", code: "STORAGE" });
    }
    for (const mock of mocks) mock.mockRestore();
  });

  test("never leaves a tab with a change that a restart would make a second time", async () => {
    const before = open();
    const id = make(before, "One\nTwo\n");
    const tab = new Tab(before, id);
    const { epoch } = tab;
    const failing = spyOn(before.repo.collabDocs, "save").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    await rewrite(before, id, (text) => text.replace("Two", "Two, by the agent"));
    failing.mockRestore();
    // The tab was told to start over with another document.
    expect(tab.last("init")!.roomEpoch).not.toBe(epoch);

    const after = crash(before);
    const back = new Tab(after, id);
    expect(back.epoch).not.toBe(tab.epoch);
    expect(back.text).toBe("One\nTwo, by the agent\n");
  });
});

test("stops retrying a save after five errors that are not storage errors, and then lets the live document close", () => {
  const ctx = open();
  const id = make(ctx, "One\n");
  const run = holdTimers();
  const log = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => log.mockRestore());
  const failing = spyOn(ctx.repo, "updateArtifact").mockImplementation(() => {
    throw new Error("not a file name");
  });
  const tab = new Tab(ctx, id);
  tab.type("One", " more");
  for (let i = 0; i < 20; i++) run(4_000);
  expect(failing).toHaveBeenCalledTimes(5);
  expect(tab.last("save_state")).toMatchObject({ isSaved: false, error: "the server could not store it" });

  // Each further edit triggers one more attempt, until a save succeeds.
  tab.type("more", " words");
  for (let i = 0; i < 20; i++) run(4_000);
  expect(failing).toHaveBeenCalledTimes(6);
  failing.mockRestore();
  tab.type("words", "!");
  run(4_000);
  expect(tab.last("save_state")).toEqual({ type: "save_state", isSaved: true });
  expect(savedText(ctx, id)).toBe("One more words!\n");

  const again = spyOn(ctx.repo, "updateArtifact").mockImplementation(() => {
    throw new Error("not a file name");
  });
  tab.type("words", "?");
  tab.leave();
  // The live document stays open while there are retries left.
  run(60_000);
  expect(ctx.collab.getLiveFiles(id)).not.toBeNull();
  for (let i = 0; i < 20; i++) run(4_000);
  expect(again).toHaveBeenCalledTimes(5);
  run(60_000);
  expect(ctx.collab.getLiveFiles(id)).toBeNull();
  expect(log.mock.calls.at(-1)![0]).toContain(`closed the live document of ${id} with edits that could not be saved`);
});

test("moving an artifact to Trash ends its connections, and it can be edited again once it is back", async () => {
  const ctx = open();
  const id = make(ctx, "One\n");
  const tab = new Tab(ctx, id);
  tab.type("One", " typed");
  await ctx.app.request(`/api/artifacts/${id}`, { method: "DELETE" });
  expect(tab.last("artifact_event")).toMatchObject({ event: "trashed" });
  expect(tab.isClosed).toBe(true);

  await ctx.app.request(`/api/artifacts/${id}/untrash`, { method: "POST" });
  // A connection from before is not heard any more, so it has to end instead of swallowing what is typed.
  tab.isClosed = false;
  tab.type("typed", " unheard");
  expect(tab.isClosed).toBe(true);

  const back = tab.comeBack(ctx, id);
  ctx.collab.flushAll();
  expect(back.text).toBe("One typed unheard\n");
  expect(savedText(ctx, id)).toBe(back.text);
});
