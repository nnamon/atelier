import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnnotationThread } from "@atelier/shared";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

const LIMITS = "# Limits\n\nThe first timeout is short.\n\nThe second timeout is longer than the first, and **ends** the call.\n";

function artifact(content: string, kind = "markdown") {
  const dir = mkdtempSync(join(tmpdir(), "atelier-comments-"));
  const { app, collab, close } = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://localhost:4173" }));
  cleanups.push(() => (close(), rmSync(dir, { recursive: true, force: true })));
  const request = async (method: string, path: string, body?: object) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const res = await app.request(`http://localhost:4173${path}`, { method, headers, body: body && JSON.stringify(body) });
    return (await res.json()) as any;
  };
  const created = request("POST", "/api/artifacts", { title: "Notes", slug: "notes", kind, content });
  const api = async (method: string, path: string, body?: object) => (await created, request(method, `/api/artifacts/notes${path}`, body));
  const tool = async (name: string, args: object = {}) => {
    await created;
    const params = { name, arguments: { idOrSlug: "notes", ...args } };
    const { result } = await request("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params });
    const { text } = result.content[0];
    return result.isError ? { error: text as string } : JSON.parse(text);
  };
  return {
    api,
    page: async (path: string) => (await app.request(`http://localhost:4173${path}`)).text(),
    tool,
    comment: async (anchor: object, body = "Why?") => (await api("POST", "/annotations", { anchor, body })) as { annotation: AnnotationThread },
    write: async (text: string) => {
      const { latestVersion } = (await api("GET", "")).artifact;
      const result = await tool("update_artifact", { content: text });
      expect(result.version ?? result).toBe(latestVersion + 1);
    },
    /** In an open tab, and not a version yet. */
    type: async (path: string, text: string) => {
      const { artifact } = await created;
      collab.join({ id: "tab", artifactId: artifact.id, send: () => {}, isBehind: () => false, close: () => {} });
      collab.syncExternalFilesToRoom(artifact.id, { [path]: text });
    },
    /** What each way of reading comments says about them. */
    told: async () => {
      const waiting = api("GET", "/wait?timeout=5");
      const feedback = await tool("read_feedback");
      const { dispatch } = await api("POST", "/feedback", {});
      const wait = await waiting;
      const threads = [wait.openAnnotations, feedback.openAnnotations, (await api("GET", "/annotations")).annotations, (await api("GET", "")).annotations];
      const prompts = [(await api("GET", "/feedback/prompt")).prompt, wait.prompt, feedback.formattedMarkdown, dispatch.payloadMarkdown];
      for (const it of threads) expect(it).toEqual(threads[0]);
      for (const it of prompts) expect(it).toBe(prompts[0]);
      return { threads: threads[0] as AnnotationThread[], prompt: prompts[0] as string };
    },
  };
}

describe("what an agent is told about a comment", () => {
  /** As a browser sends it. */
  const second = { type: "text", quote: "timeout", before: "The first timeout is short.\nThe second ", after: " is longer than the first, and ends the call.", near: 0.5, line: 5 };

  it("has the line where the words are now, and what stands around them", async () => {
    const { comment, type, told } = artifact(LIMITS);
    await comment(second, "How long?\n\n# Really");
    const longer = LIMITS.replace("# Limits\n", "# Limits\n\nThere is a timeout for the first call.\n\nAnd one more timeout.\n");
    await type("index.md", longer);
    const { threads, prompt } = await told();
    expect(threads).toMatchObject([{ anchor: { quote: "timeout", filePath: "index.md", line: 9 } }]);
    expect(threads[0]!.quoteNote).toBeUndefined();
    expect(prompt).toContain("[text · `index.md:9`]");
    expect(prompt).toContain("   > timeout\n   (in “The first timeout is short. The second **timeout** is longer than the first, and ends the …”)\n");
    // All of what somebody wrote belongs to their comment.
    expect(prompt).toContain("\n   How long?\n\n   # Really\n");
  });

  it("says when the words were changed, or are gone", async () => {
    const { comment, write, told } = artifact(LIMITS);
    await comment(second);
    await write(LIMITS.replace("second timeout", "second limit"));
    expect((await told()).threads).toMatchObject([{ anchor: { line: 5 }, quoteNote: expect.stringContaining("edited") }]);
    await write("# Something else\n");
    const { threads, prompt } = await told();
    expect(threads).toMatchObject([{ anchor: { quote: "timeout", filePath: "index.md" }, quoteNote: expect.stringContaining("no longer in the document") }]);
    expect(threads[0]!.anchor.line).toBeUndefined();
    expect(prompt).toContain("[text · `index.md`]");
    expect(prompt).toContain("(Quoted text is no longer in the document.)");
  });

  it("has the slide that the words are on now", async () => {
    const { comment, write, told } = artifact("# One\n\n---\n\n# Two\n\nWords here\n", "deck");
    await comment({ type: "element", quote: "Words here", before: "Two\n", after: "", slideIndex: 1 });
    await write("# One\n\n---\n\n# New\n\n---\n\n# Two\n\nWords here\n");
    const { threads, prompt } = await told();
    expect(threads).toMatchObject([{ anchor: { slideIndex: 2, line: 11 } }]);
    expect(prompt).toContain("`slides.md:11` · slide 3");
  });

  it("names the source of a part of a page", async () => {
    const { comment, told } = artifact("<main>\n  <h1>Orders</h1>\n  <p>Nothing &amp; nobody <b>yet</b></p>\n</main>\n", "html");
    await comment({ type: "element", selector: "main > p", quote: "Nothing & nobody yet", xPct: 10, yPct: 20 });
    const { threads, prompt } = await told();
    expect(threads).toMatchObject([{ anchor: { selector: "main > p", filePath: "index.html", line: 3 } }]);
    expect(prompt).toContain("`main > p` · `index.html:3`");
  });

  it("can only be made in the studio", async () => {
    const { api, page } = artifact("<h1>Orders</h1>", "html");
    await api("PUT", "/share", { visibility: "public" });
    const inStudio = (await api("POST", "/sandbox", {})).html as string;
    expect(inStudio).toMatch(/var atelierComments\s*=/);
    expect(inStudio).not.toContain("const atelierComments = null");
    for (const path of ["/api/public/artifacts/notes/sandbox", "/api/artifacts/notes/export/html"]) {
      expect(await page(path)).toContain("const atelierComments = null");
    }
  });
});

describe("a comment by an agent", () => {
  it("only needs a line, or words that are there once", async () => {
    const { tool, write, told } = artifact(LIMITS);
    const byLine = await tool("create_annotation", { body: "Why?", anchor: { line: 5 } });
    expect(byLine.anchor).toMatchObject({ type: "text", quote: "The second timeout is longer than the first, and **ends** the call.", filePath: "index.md", line: 5 });
    await tool("create_annotation", { body: "Why?", anchor: { type: "text", quote: "timeout", line: 5 } });
    await tool("create_annotation", { body: "Why?", anchor: { type: "text", quote: "first timeout" } });
    await write(`Before.\n\n${LIMITS}`);
    expect((await told()).threads.map(({ anchor }) => anchor.line)).toEqual([7, 7, 5]);
  });

  it("isn't saved when it is about something that isn't there", async () => {
    const { api, tool, comment, told } = artifact(LIMITS);
    const wrong: Array<[object, string]> = [
      [{ quote: "third timeout" }, '"third timeout" is not in "index.md"'],
      [{ quote: "timeout" }, "more than once"],
      [{ line: 50 }, "has only 6 lines"],
      [{ quote: "timeout", filePath: "other.md" }, 'There is no file "other.md"'],
    ];
    for (const [anchor, message] of wrong) {
      expect((await tool("create_annotation", { body: "Why?", anchor })).error).toContain(message);
      const sent = await api("POST", "/annotations", { body: "Why?", anchor, authorType: "agent" });
      expect(sent).toMatchObject({ error: expect.stringContaining(message), code: "WRONG_PLACE" });
    }
    expect((await api("GET", "/annotations")).annotations).toEqual([]);
    // What a person wrote is never lost: somebody else may just have changed the words.
    await comment({ type: "text", quote: "third timeout" });
    expect((await told()).threads).toMatchObject([{ quoteNote: expect.stringContaining("no longer in the document") }]);
  });
});
