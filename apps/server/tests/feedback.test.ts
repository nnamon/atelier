import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

const PAGE = Array.from({ length: 5_000 }, (_, i) => `<p>Paragraph ${i} of a long page.</p>`).join("\n");

describe("an agent that waits", () => {
  function waiting(headers = {}) {
    const dir = mkdtempSync(join(tmpdir(), "atelier-waiting-"));
    const { app, repo, events, close } = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir }));
    cleanups.push(() => (close(), rmSync(dir, { recursive: true, force: true })));
    const { id } = repo.createArtifact({
      title: "Notes",
      files: { "index.md": "One" },
      visibility: "private",
      authorType: "agent",
      authorLabel: "Agent",
    });
    const url = `/api/artifacts/${id}`;
    const send = (method: string, path: string, body?: object) =>
      app.request(url + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
    return { answer: app.request(`${url}/wait`, { headers }) as Promise<Response>, send, count: () => events.getWatchers(id).count };
  }

  it("hears something now and then, so that no proxy or client hangs up", async () => {
    const { setInterval } = globalThis;
    const faster = spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms: number, ...args: []) =>
      setInterval(run, ms / 1000, ...args)) as never);
    cleanups.push(() => faster.mockRestore());
    const { answer, send, count } = waiting({ "accept-encoding": "gzip" });
    const { headers, body } = await answer;
    // Compressed, it would only leave the server once it is complete.
    expect([headers.get("content-type"), headers.get("content-encoding")]).toEqual(["application/json", null]);
    const reader = body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (text.length < 5) text += (await reader.read()).value;
    expect(text.trim()).toBe("");
    await send("POST", "/annotations", { body: "Shorter, please." });
    for (let part = await reader.read(); !part.done; part = await reader.read()) text += part.value;
    expect(JSON.parse(text)).toMatchObject({ timedOut: false, events: [{ payload: { body: "Shorter, please." } }] });
    expect(count()).toBe(0);
  });

  it("is told when the artifact is thrown away", async () => {
    const { answer, send, count } = waiting();
    const res = await answer;
    await send("DELETE", "");
    expect(await res.json()).toEqual({ error: "This artifact was moved to Trash", code: "IN_TRASH" });
    expect(count()).toBe(0);
  });

  it("is forgotten when it hangs up", async () => {
    const { answer, count } = waiting();
    const { body } = await answer;
    expect(count()).toBe(1);
    await body!.cancel();
    expect(count()).toBe(0);
  });
});

/** An artifact that an agent wrote in two versions. */
function longPage() {
  const dir = mkdtempSync(join(tmpdir(), "atelier-feedback-"));
  const { app, repo, collab, close } = createAtelierApp(
    loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173" })
  );
  cleanups.push(() => (close(), rmSync(dir, { recursive: true, force: true })));
  const agent = { authorType: "agent", authorLabel: "Agent" } as const;
  const { id } = repo.createArtifact({ title: "Long", files: { "index.html": "<p>Draft</p>" }, visibility: "private", ...agent });
  repo.updateArtifact(id, { content: PAGE, replaceAll: false, ...agent });

  const get = async <T>(path: string) => (await (await app.request(`/api/artifacts/${id}${path}`)).json()) as T;
  const tool = async <T>(name: string, args: Record<string, unknown> = {}) => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { idOrSlug: id, ...args } } }),
    });
    const { result } = (await res.json()) as { result: { content: Array<{ text: string }> } };
    return JSON.parse(result.content[0]!.text) as T;
  };
  return {
    /** Everything that tells an agent what people did. */
    told: async () => {
      const waiting = get<{ prompt: string; diff: { fromVersion: number; unified: string } | null }>("/wait?timeout=5");
      const mcp = await tool<{ formattedMarkdown: string; humanDiff: { fromVersion: number; additions: number } | null }>("read_feedback");
      const sent = await app.request(`/api/artifacts/${id}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const { dispatch } = (await sent.json()) as { dispatch: { payloadMarkdown: string } };
      const wait = await waiting;
      const prompts = [(await get<{ prompt: string }>("/feedback/prompt")).prompt, wait.prompt, mcp.formattedMarkdown, dispatch.payloadMarkdown];
      return { prompts, wait: wait.diff, mcp: mcp.humanDiff };
    },
    diff: (args = {}) => tool<{ note?: string; fromVersion: number; toVersion: number; additions: number; unified: string }>("get_diff", args),
    person: (content: string) => repo.updateArtifact(id, { content, replaceAll: false, authorType: "human", authorLabel: "You" }),
    /** In an open tab, and not a version yet. */
    type: (content: string) => {
      collab.join({ id: "tab", artifactId: id, send: () => {}, isBehind: () => false, close: () => {} });
      collab.syncExternalFilesToRoom(id, { "index.html": content });
    },
  };
}

describe("what an agent is told about people's edits", () => {
  it("is nothing when nobody edited, however much agents wrote", async () => {
    const { told, diff } = longPage();
    const { prompts, wait, mcp } = await told();
    for (const prompt of prompts) {
      expect(prompt).not.toContain("Direct Human Edits");
      expect(prompt.length).toBeLessThan(600);
    }
    expect(wait).toBeNull();
    expect(mcp).toBeNull();
    expect(await diff()).toMatchObject({ note: expect.stringContaining("No human edits since v2"), additions: 0 });
  });

  it("starts at the last version an agent wrote", async () => {
    const { told, diff, person } = longPage();
    person(PAGE.replace("Paragraph 7 of", "The seventh paragraph of"));
    person(PAGE.replace("Paragraph 7 of", "The seventh paragraph of").replace("Paragraph 9 of", "The ninth of"));
    const { prompts, wait, mcp } = await told();
    for (const prompt of prompts) {
      expect(prompt).toContain("## Direct Human Edits since v2 (+2 -2 in 1 file)");
      expect(prompt).toContain("+<p>The seventh paragraph of a long page.</p>");
      expect(prompt).toContain("+<p>The ninth of a long page.</p>");
      expect(prompt.length).toBeLessThan(2_000);
    }
    expect(wait).toMatchObject({ fromVersion: 2 });
    expect(mcp).toMatchObject({ fromVersion: 2, additions: 2 });
    expect(await diff()).toMatchObject({ fromVersion: 2, toVersion: 4, additions: 2 });
    expect(await diff({ toVersion: 3 })).toMatchObject({ fromVersion: 2, toVersion: 3, additions: 1 });
    expect(await diff({ toVersion: 1 })).toMatchObject({ fromVersion: 0, toVersion: 1, additions: 1 });
  });

  it("includes what is not a version yet", async () => {
    const { told, diff, type } = longPage();
    type(PAGE.replace("Paragraph 7 of", "The seventh paragraph of"));
    for (const prompt of (await told()).prompts) expect(prompt).toContain("## Direct Human Edits since v2 (+1 -1 in 1 file)");
    expect(await diff()).toMatchObject({ fromVersion: 2, additions: 1 });
  });

  it("stays short when somebody pasted a whole book", async () => {
    const { told, person } = longPage();
    person("<p>A book.</p>\n".repeat(30_000));
    const { prompts, wait } = await told();
    for (const prompt of prompts) {
      expect(prompt).toContain("(+30000 -5000 in 1 file)");
      expect(prompt).toMatch(/_\d+ more characters truncated\. Call `get_diff` with `filePath` to inspect a single file\._/);
      expect(prompt.length).toBeLessThan(21_000);
    }
    expect(wait!.unified.length).toBeLessThanOrEqual(20_000);
  });
});

describe("GET /api/artifacts/:id", () => {
  it("leaves out the texts that the caller has", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atelier-bundle-"));
    const { app, repo, collab, close } = createAtelierApp(
      loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173" })
    );
    cleanups.push(() => (close(), rmSync(dir, { recursive: true, force: true })));
    const files = { "index.html": PAGE, "a.css": "p { color: red }", "b.css": "" };
    const { id } = repo.createArtifact({ title: "R", files, visibility: "private", authorType: "agent", authorLabel: "Agent" });
    const get = async (query = "") => {
      const text = await (await app.request(`/api/artifacts/${id}${query}`)).text();
      return { size: text.length, ...(JSON.parse(text) as { artifact: { files: Record<string, string> }; fileTags: Record<string, string> }) };
    };

    const first = await get();
    expect(first.artifact.files).toEqual(files);
    expect(Object.keys(first.fileTags)).toEqual(Object.keys(files));
    const have = `have=${Object.values(first.fileTags).join(",")}`;

    const again = await get(`?${have}`);
    expect(again.artifact.files).toEqual({});
    expect(again.fileTags).toEqual(first.fileTags);
    expect(again.size).toBeLessThan(2_000);

    // What people type counts before it is a version.
    collab.join({ id: "tab", artifactId: id, send: () => {}, isBehind: () => false, close: () => {} });
    collab.syncExternalFilesToRoom(id, { ...files, "a.css": "p { color: blue }" });
    const typed = await get(`?${have}`);
    expect(typed.artifact.files).toEqual({ "a.css": "p { color: blue }" });
    expect(typed.fileTags["index.html"]).toBe(first.fileTags["index.html"]!);
    expect((await get(`?v=1&${have}`)).artifact.files).toEqual({});
  });
});
