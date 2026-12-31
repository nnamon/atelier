import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, test as base, type BrowserContext, type Locator, type Page } from "@playwright/test";

export { expect };

/**
 * Browsers let a page on localhost do more than one on any other plain http address, such as a home server. Tests use a
 * made-up name where the browser can be told to look it up on this computer.
 */
const HOST = { chromium: "atelier.test", firefox: "atelier.test", webkit: "127.0.0.1" };

export const OWNER_SECRET = "owner-secret";

/** A server with a library of its own, which a test can fill, stop, and start again. */
class Atelier {
  readonly url: string;
  private server: ChildProcess | null = null;
  private count = 0;

  constructor(
    host: string,
    private readonly port: number,
    private readonly root: string,
    private readonly dataDir: string
  ) {
    this.url = `http://${host}:${port}`;
  }

  /** In production mode people have to sign in. */
  async start(mode: "local" | "production" = "local"): Promise<void> {
    this.server = spawn("bun", ["run", "apps/server/src/index.ts"], {
      cwd: this.root,
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...process.env,
        ATELIER_MODE: mode,
        ATELIER_OWNER_SECRET: OWNER_SECRET,
        ATELIER_HOST: "127.0.0.1",
        ATELIER_PORT: String(this.port),
        ATELIER_PUBLIC_URL: this.url,
        ATELIER_DATA_DIR: this.dataDir,
        ATELIER_BACKUP_DIR: "",
      },
    });
    while (!(await this.api("/health").catch(() => null))) await wait(50);
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const hasStopped = once(this.server, "exit");
    this.server.kill();
    await hasStopped;
    this.server = null;
  }

  async api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${this.port}/api${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER_SECRET}` },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${await response.text()}`);
    return (await response.json()) as T;
  }

  /** Adds an artifact that anyone with the link can see, and returns its slug. */
  async add(kind: "markdown" | "html" | "deck" | "svg", content: string, more: Record<string, unknown> = {}): Promise<string> {
    const slug = `${kind}-${++this.count}`;
    await this.api("/artifacts", "POST", { slug, title: slug, kind, content, visibility: "unlisted", ...more });
    return slug;
  }

  /** Has an agent write a new version. */
  async update(slug: string, content: string): Promise<void> {
    await this.api(`/artifacts/${slug}`, "PUT", { content, authorType: "agent", authorLabel: "Agent" });
  }

  async textOf(slug: string): Promise<string> {
    type Reply = { artifact: { files: Record<string, string>; entryFile: string } };
    const { artifact } = await this.api<Reply>(`/artifacts/${slug}`);
    return artifact.files[artifact.entryFile]!;
  }
}

export const test = base.extend<object, { atelier: Atelier }>({
  atelier: [
    async ({ browserName }, use, { workerIndex, config }) => {
      const dataDir = await mkdtemp(join(tmpdir(), "atelier-e2e-"));
      const atelier = new Atelier(HOST[browserName], 4300 + workerIndex, join(config.rootDir, ".."), dataDir);
      await atelier.start();
      await use(atelier);
      await atelier.stop();
      await rm(dataDir, { recursive: true });
    },
    { scope: "worker" },
  ],
});

const NUMBERS = Array.from({ length: 60 }, (_, i) => i + 1);
const paragraph = (n: number) =>
  `Paragraph ${n} has enough words to take several lines, because a reader notices when what they look at moves away from under their eyes, and because lines break at other words in every window.`;

export const longDocument = (start = "") =>
  `# A long document\n\n${start}\n\n[To part 40](#part-40)\n\n${NUMBERS.map((n) => `## Part ${n}\n\n${paragraph(n)}`).join("\n\n")}`;

export const longPage = (start = "") => `<!doctype html>
<style>body { max-width: 700px; margin: 0 auto; font: 16px/1.6 sans-serif }</style>
<h1>A long page</h1>${start}<a href="#part-40">To part 40</a>
${NUMBERS.map((n) => `<h2 id="part-${n}">Part ${n}</h2><p>${paragraph(n)}</p>`).join("\n")}`;

/** The text of the artifact on screen: a document, or a web page in its frame. It is still that after a reload. */
export async function textOf(page: Page): Promise<Locator> {
  // The library's list is a `main`.
  const stage = page.locator("[data-stage]:not(main)");
  // Nobody has to click first to scroll with the keyboard.
  await expect(stage).toBeFocused();
  const isPage = await stage.evaluate((el) => el.localName === "iframe");
  return isPage ? stage.contentFrame().locator("body") : stage.locator("article");
}

export async function open(page: Page, url: string): Promise<Locator> {
  await page.goto(url);
  return textOf(page);
}

/** Opens a document in an editor. */
export async function edit(page: Page, url: string, view: "Edit" | "Split" | "Raw" = "Edit"): Promise<Locator> {
  await page.goto(url);
  await page.getByRole("button", { name: view, exact: true }).click();
  const text = page.locator(".cm-content");
  await expect(text).toBeVisible();
  return text;
}

/** What somebody reads: the first paragraph that starts below the bar, and where it is in the window. */
interface Passage {
  words: string;
  top: number;
}

/** The paragraph a passage is, in a document or its source. */
export const find = (text: Locator, { words }: Pick<Passage, "words">) => text.getByText(new RegExp(`^${words} `));

const topOf = async (text: Locator, words: string) =>
  (await find(text, { words }).boundingBox({ timeout: 5_000 }))?.y ?? NaN;

/** Waits until nothing moves any more. */
export async function passageIn(text: Locator): Promise<Passage> {
  const look = async () => {
    const words = await text.evaluate((root) => {
      const numbered = [...root.querySelectorAll("p")].filter((p) => p.textContent!.startsWith("Paragraph"));
      return numbered.find((p) => p.getBoundingClientRect().top > 80)!.textContent!.split(" ", 2).join(" ");
    });
    return { words, top: await topOf(text, words) };
  };
  let passage = await look();
  for (;;) {
    await wait(300);
    const now = await look();
    if (now.words === passage.words && now.top === passage.top) return now;
    passage = now;
  }
}

export async function scrollDown(page: Page, text: Locator): Promise<Passage> {
  for (let i = 0; i < 5; i++) await page.keyboard.press("PageDown");
  const passage = await passageIn(text);
  expect(passage.words).not.toBe("Paragraph 1");
  return passage;
}

/** Checks that somebody reads the same as before, in the same place, and goes on doing so. */
export async function expectStillReading(text: Locator, { words, top }: Passage, maxPx = 5): Promise<void> {
  const moved = async () => Math.abs((await topOf(text, words)) - top);
  await expect.poll(moved, `how far "${words}" has moved`).toBeLessThanOrEqual(maxPx);
  await wait(500);
  expect(await moved(), `how far "${words}" has moved after a moment`).toBeLessThanOrEqual(maxPx);
}

/** Answers for other sites, so that tests need no internet. */
export async function fakeOtherSites(context: BrowserContext): Promise<void> {
  await context.route("https://example.com/**", (route) => route.fulfill({ contentType: "text/html", body: "Elsewhere" }));
}
