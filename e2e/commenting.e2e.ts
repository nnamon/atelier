import { type Page } from "@playwright/test";
import { edit, expect, expectStillReading, find, longDocument, open, passageIn, scrollDown, test, textOf } from "./atelier.js";

interface Comment {
  id: string;
  body: string;
  anchor: { quote?: string; line?: number; slideIndex?: number };
}

const panel = (page: Page) => page.locator("aside");

async function select(page: Page, words: string, within: string): Promise<void> {
  await page.locator(within).evaluate((el, words) => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      const at = text.data.indexOf(words);
      if (at >= 0) return getSelection()!.setBaseAndExtent(text, at, text, at + words.length);
    }
  }, words);
}

/** Writes a comment about what was picked, and waits until it is there. */
async function write(page: Page, body: string): Promise<void> {
  const field = page.locator("textarea:visible").first();
  await expect(field).toBeFocused();
  await field.fill(body);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page).getByText(body, { exact: true }).first()).toBeVisible();
}

/** The words that are marked in a document or on a slide, and the block that each is in. */
const marked = (page: Page) =>
  page.evaluate(() =>
    [...CSS.highlights]
      .filter(([name]) => name.startsWith("comment"))
      .flatMap(([, ranges]) => [...ranges] as Range[])
      .map((range) => `${range} in: ${range.startContainer.parentElement!.closest("p, li, h1, h2")!.textContent}`)
  );

const PHASES = `# Phases

The timeout of the first phase.

The timeout of the **second** phase.

- The timeout of the third phase
`;

test("a comment stays with the words it is about while an agent rewrites what is around them", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", PHASES);
  await open(page, `${atelier.url}/a/${slug}`);
  await select(page, "timeout", "article p:has(strong)");
  await page.getByRole("button", { name: "Comment on selection" }).click();
  await write(page, "How long?");
  await expect.poll(() => marked(page)).toEqual(["timeout in: The timeout of the second phase."]);

  await atelier.update(
    slug,
    `# Phases\n\nEvery timeout is new.\n\n- The timeout of the third phase\n\nHere the timeout of the **second** phase is longer.\n\nThe timeout of the first phase.\n`
  );
  await expect.poll(() => marked(page)).toEqual(["timeout in: Here the timeout of the second phase is longer."]);
  const { annotations } = await atelier.api<{ annotations: Comment[] }>(`/artifacts/${slug}/annotations`);
  expect(annotations).toMatchObject([{ body: "How long?", anchor: { quote: "timeout", line: 7 } }]);
});

test("nothing moves when somebody else comments on what is on the screen", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", longDocument());
  const text = await open(page, `${atelier.url}/a/${slug}`);
  const passage = await scrollDown(page, text);
  const next = Number(passage.words.split(" ")[1]);
  for (const n of [next - 1, next, next + 1]) {
    const anchor = { type: "text", quote: `Paragraph ${n} has enough words` };
    await atelier.api(`/artifacts/${slug}/annotations`, "POST", { body: "Why?", authorLabel: "Somebody", anchor });
  }
  await expect(page.locator("[data-ann-id]")).toHaveCount(3);
  await expectStillReading(text, passage, 0);
});

test("a click on a comment leads to its words in every view, and later changes of the view don't go back there", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", longDocument());
  const anchor = { type: "text", quote: "Paragraph 40 has enough words" };
  await atelier.api(`/artifacts/${slug}/annotations`, "POST", { body: "Why?", authorLabel: "Somebody", anchor });
  const url = `${atelier.url}/a/${slug}`;
  const words = { words: "Paragraph 40" };
  const comment = panel(page).getByText("Why?", { exact: true });
  for (const view of ["Edit", "Raw"] as const) {
    const text = await edit(page, url, view);
    await comment.click();
    await expect(find(text, words), view).toBeInViewport();
    await expect(page.getByRole("button", { name: "Raw", exact: true })).toHaveAttribute("data-active", String(view === "Raw"));
  }

  const text = await open(page, url);
  await comment.click();
  await expect(find(text, words)).toBeInViewport();
  await page.locator("[data-stage]").focus();
  await page.keyboard.press("Home");
  await expect(find(text, { words: "Paragraph 1" })).toBeInViewport();
  await scrollDown(page, text);
  const passage = await passageIn(text);
  await page.keyboard.press("e");
  await expect(find(page.locator(".cm-content"), passage)).toBeInViewport();
  await page.getByRole("button", { name: "Reading", exact: true }).click();
  await expect(find(await textOf(page), passage)).toBeInViewport();
});

const SLIDES = [
  "# Opening\n\nSee [the numbers](#the-numbers).",
  "# Second\n\nThe total is in here twice, the total.",
  "# The numbers\n\n```js\nconst total = 1;\n```",
];
const deck = (...slides: string[]) => slides.join("\n\n---\n\n");

test("a comment on a slide moves with the slide, and its link opens it there", async ({ atelier, page }) => {
  const slug = await atelier.add("deck", deck(...SLIDES));
  const url = `${atelier.url}/a/${slug}`;
  const heading = (name: string) => page.getByRole("heading", { name });
  await page.goto(url);
  await expect(heading("Opening")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(heading("Second")).toBeVisible();
  await select(page, "the total", "article");
  await page.getByRole("button", { name: "Comment on selection" }).click();
  await write(page, "Which one?");

  await atelier.update(slug, deck("# Before all\n\nThe total", ...SLIDES));
  const { annotations } = await atelier.api<{ annotations: Comment[] }>(`/artifacts/${slug}/annotations`);
  await page.goto(`${url}?thread=${annotations[0]!.id}`);
  await expect(heading("Second")).toBeVisible();
  await expect.poll(() => marked(page)).toEqual(["the total in: The total is in here twice, the total."]);
  await page.locator("[data-stage]").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(heading("Opening")).toBeVisible();
  await expect.poll(() => marked(page)).toEqual([]);
});

test("links and code work on slides, and Space shows all of a tall slide first", async ({ atelier, page }) => {
  const tall = `# Tall\n\n${Array.from({ length: 40 }, (_, i) => `Line ${i}`).join("\n\n")}`;
  await page.goto(`${atelier.url}/a/${await atelier.add("deck", deck(...SLIDES, tall, "# Last"))}`);
  const heading = (name: string) => page.getByRole("heading", { name });
  await page.getByRole("link", { name: "the numbers" }).click();
  await expect(heading("The numbers")).toBeVisible();
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByText("Copied code")).toBeVisible();
  await page.locator("[data-stage]").focus();
  await page.keyboard.press("ArrowRight");
  await expect(heading("Tall")).toBeInViewport();
  await page.keyboard.press("Space");
  await expect(heading("Tall")).not.toBeInViewport();
  await expect(heading("Last")).toBeHidden();
  await expect(async () => {
    await page.keyboard.press("Space");
    await expect(heading("Last")).toBeInViewport({ timeout: 500 });
  }).toPass();
});

const PLAN = `<h1>Plan</h1><p>The cost is 40.</p><p>The time is short.</p>
<dialog><p style="width: 90vw; height: 80vh">Settings</p></dialog>`;

test("a comment on a web page finds its words in the next version, and no dialog is under its pin", async ({ atelier, page }) => {
  const slug = await atelier.add("html", PLAN);
  const text = await open(page, `${atelier.url}/a/${slug}`);
  // Somebody changes their mind after the first one.
  for (const words of ["The time is short.", "The cost is 40."]) {
    await page.getByRole("button", { name: "Annotate" }).click();
    await text.getByText(words).click();
    await expect(page.getByPlaceholder("Comment on this spot")).toBeFocused();
  }
  await write(page, "Too much");

  const pin = page.locator("[data-stage]").contentFrame().locator("[data-atelier-pin-id]");
  const isBeside = async (words: string) => {
    const [at, box] = await Promise.all([pin.boundingBox(), text.getByText(words).boundingBox()]);
    return Boolean(at && box && at.y < box.y + box.height && at.y + at.height > box.y);
  };
  await expect.poll(() => isBeside("The cost is 40.")).toBe(true);
  await atelier.update(slug, PLAN.replace("<h1>Plan</h1><p>The cost is 40.</p>", "<h1>New plan</h1><ul><li>Cheap<li>In short: The cost is 40.</ul>"));
  await expect.poll(() => isBeside("In short: The cost is 40.").catch(() => false)).toBe(true);
  await text.evaluate(() => document.querySelector("dialog")!.showModal());
  await expect(pin).toBeHidden();
});

test("a page that still waits for a script gets its comments when it has loaded, and pins follow what scrolls in it", async ({ atelier, page }) => {
  const script = "https://cdn.jsdelivr.net/npm/slow";
  let answer: (() => Promise<void>) | undefined;
  await page.route(script, (route) => {
    answer = () => route.fulfill({ contentType: "text/javascript", body: "" });
  });
  const rows = Array.from({ length: 60 }, (_, i) => `<p>Row ${i}.</p>`).join("");
  const slug = await atelier.add("html", `<head><script src="${script}"></script></head><body><div style="height: 300px; overflow: auto">${rows}</div>`);
  const comment = (body: string, quote: string) =>
    atelier.api(`/artifacts/${slug}/annotations`, "POST", { body, authorLabel: "Somebody", anchor: { type: "element", tagName: "p", quote } });
  await comment("Why the second?", "Row 2.");
  await page.goto(`${atelier.url}/a/${slug}`);
  await expect.poll(() => Boolean(answer)).toBe(true);
  await comment("Why the fourth?", "Row 4.");
  await expect(panel(page).getByText("Why the fourth?", { exact: true })).toBeVisible();
  await answer!();

  const text = page.locator("[data-stage]").contentFrame();
  const pins = text.locator("[data-atelier-pin-id]");
  await expect(pins.filter({ visible: true })).toHaveCount(2);
  await expect(page.getByText("Runtime error")).toHaveCount(0);
  await text.locator("div").first().evaluate((box) => (box.scrollTop = 600));
  await expect(pins.filter({ visible: true })).toHaveCount(0);
});

test("a finger can scroll while annotating, and picks something with a tap", async ({ atelier, browser, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium lets a test move a finger");
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const paragraphs = Array.from({ length: 60 }, (_, i) => `<p>Paragraph ${i} of a page</p>`).join("");
  const text = await open(page, `${atelier.url}/a/${await atelier.add("html", `<meta name="viewport" content="width=device-width">${paragraphs}`)}`);
  await page.getByLabel("Pin comment").tap();
  const devtools = await context.newCDPSession(page);
  const finger = (type: string, y?: number) =>
    devtools.send("Input.dispatchTouchEvent", { type: type as "touchMove", touchPoints: y === undefined ? [] : [{ x: 200, y }] });
  await finger("touchStart", 600);
  for (let y = 580; y >= 300; y -= 40) await finger("touchMove", y);
  await finger("touchEnd");
  await expect.poll(() => text.evaluate(() => scrollY)).toBeGreaterThan(150);
  const field = page.locator("textarea:visible");
  await page.waitForTimeout(800);
  await expect(field).toHaveCount(0);
  await page.touchscreen.tap(60, 400);
  await expect(field).toBeVisible();
  await context.close();
});
