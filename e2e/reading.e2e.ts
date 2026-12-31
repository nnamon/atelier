import { type Locator } from "@playwright/test";
import {
  expect,
  expectStillReading,
  find,
  longDocument,
  longPage,
  open,
  passageIn,
  scrollDown,
  test,
  textOf,
} from "./atelier.js";

const LONG = { markdown: longDocument, html: longPage };
/** Lines break at other words in another width. */
const TWO_LINES_PX = 60;

for (const kind of ["markdown", "html"] as const) {
  for (const section of ["a", "s"]) {
    test.describe(`long ${kind} at /${section}/`, () => {
      let text: Locator;
      test.beforeEach(async ({ atelier, page }) => {
        text = await open(page, `${atelier.url}/${section}/${await atelier.add(kind, LONG[kind]())}`);
      });

      test("scrolls by keyboard at once, and a reload returns to the passage", async ({ page }) => {
        const passage = await scrollDown(page, text);
        await page.reload();
        await expectStillReading(text, passage);
      });

      test("a link to a part is one step back", async ({ page }) => {
        const first = text.getByRole("heading", { name: /^Part 1\b/ });
        const linked = text.getByRole("heading", { name: /^Part 40\b/ });
        await text.getByRole("link", { name: "To part 40" }).click();
        await expect(linked).toBeInViewport();
        await passageIn(text);
        await page.goBack();
        await expect(first).toBeInViewport();
        await page.goForward();
        await expect(linked).toBeInViewport();
      });

      test("the passage stays when the window gets narrower and wider", async ({ page }) => {
        const passage = await scrollDown(page, text);
        for (const width of [1000, 700, 1400]) {
          await page.setViewportSize({ width, height: 800 });
          await expectStillReading(text, passage, TWO_LINES_PX);
        }
      });
    });
  }

  test(`${kind}: the comments and the source can be opened without losing the passage`, async ({ atelier, page }) => {
    const text = await open(page, `${atelier.url}/a/${await atelier.add(kind, LONG[kind]())}`);
    const passage = await scrollDown(page, text);
    await page.keyboard.press("r");
    await expect(page.getByPlaceholder("Add a comment")).toBeVisible();
    await expectStillReading(text, passage);
    await page.keyboard.press("c");
    await expect(page.locator(".cm-editor")).toBeVisible();
    await page.locator("body").press("c");
    await expectStillReading(text, passage);
  });

  test(`${kind}: an agent's changes don't move the passage, and Back still leaves`, async ({ atelier, page }) => {
    const slug = await atelier.add(kind, LONG[kind]("First version."));
    await page.goto(`${atelier.url}/all`);
    await page.getByRole("link", { name: slug, exact: true }).click();
    const text = await textOf(page);
    const passage = await scrollDown(page, text);
    for (const version of ["Second", "Third"]) {
      await atelier.update(slug, LONG[kind](`${version} version, with a few more words than the one before it.`));
      await expect(text).toContainText(`${version} version`);
      await expectStillReading(text, passage);
    }
    await page.goBack();
    await expect(page).toHaveURL(`${atelier.url}/all`);
  });
}

test("every other view of a document opens at the passage, and leads back to it", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", longDocument("First version."), { authorLabel: "Somebody else" });
  await atelier.update(slug, longDocument("Second version.\n\nWith a line more."));
  const text = await open(page, `${atelier.url}/a/${slug}`);
  await page.getByTitle("Version history").click();
  await page.locator("[data-stage]").focus();
  const passage = await scrollDown(page, text);
  const shownInEditor = find(page.locator(".cm-content"), passage);

  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await expect(shownInEditor).toBeInViewport();
  await page.getByRole("button", { name: "Rendered", exact: true }).click();
  await expectStillReading(text, passage);

  await page.getByTitle(/^See what changed/).click();
  await expect(page.locator(".sp-diff-prose")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expectStillReading(text, passage);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(shownInEditor).toBeInViewport();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect(text).toContainText("First version.");
  await expect(find(text, passage)).toBeInViewport();
  await page.getByRole("button", { name: "Latest", exact: true }).click();
  await expect(shownInEditor).toBeInViewport();
});

test("a document that wasn't opened before starts at its top", async ({ atelier, page }) => {
  const other = await atelier.add("markdown", longDocument("The other one."));
  const text = await open(page, `${atelier.url}/a/${await atelier.add("markdown", longDocument(`[[${other}]]`))}`);
  await scrollDown(page, text);
  await page.reload();
  expect((await passageIn(text)).words).not.toBe("Paragraph 1");
  await text.getByRole("link", { name: other }).evaluate((link) => (link as HTMLElement).click());
  await expect(text).toContainText("The other one.");
  expect((await passageIn(text)).words).toBe("Paragraph 1");
});

test("the library comes back where it was left", async ({ atelier, page }) => {
  for (let i = 0; i < 40; i++) await atelier.add("markdown", `# Number ${i}`);
  await page.goto(`${atelier.url}/all`);
  const cards = page.locator("main a[href*='/a/']");
  await cards.nth(30).scrollIntoViewIfNeeded();
  const before = await cards.nth(30).boundingBox();
  await cards.nth(30).click();
  await expect(page.locator("[data-stage]")).toBeVisible();
  await page.goBack();
  await expect.poll(async () => (await cards.nth(30).boundingBox())?.y).toBeCloseTo(before!.y, 0);
});

for (const section of ["a", "s"]) {
  test(`a deck at /${section}/ opens on the slide it was left on`, async ({ atelier, page }) => {
    const slug = await atelier.add("deck", "# One\n\n---\n\n# Two\n\n---\n\n# Three");
    await page.goto(`${atelier.url}/${section}/${slug}`);
    await expect(page.getByRole("heading", { name: "One" })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("heading", { name: "Three" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Three" })).toBeVisible();
  });
}

test("a half-written comment survives closing the panel and a reload", async ({ atelier, page }) => {
  await open(page, `${atelier.url}/a/${await atelier.add("markdown", longDocument())}`);
  const comment = page.getByPlaceholder("Add a comment");
  await page.keyboard.press("r");
  await comment.fill("Half a thought");
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect(comment).toBeHidden();
  await page.keyboard.press("r");
  await expect(comment).toHaveValue("Half a thought");
  await page.reload();
  await expect(comment).toHaveValue("Half a thought");
});

test("a comment can be about a long passage, and a reply can have several lines", async ({ atelier, page }) => {
  const slug = await atelier.add("html", longPage());
  const text = await open(page, `${atelier.url}/a/${slug}`);
  await page.getByRole("button", { name: "Annotate" }).click();
  await text.evaluate((body) => {
    const paragraphs = body.querySelectorAll("p");
    getSelection()!.setBaseAndExtent(paragraphs[0]!, 0, paragraphs[5]!, 1);
  });
  await find(text, { words: "Paragraph 3" }).click();
  await page.getByPlaceholder("Comment on this spot").fill("Shorten this.");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByRole("button", { name: "Reply" }).click();
  const reply = page.getByPlaceholder("Write a reply");
  await reply.fill("Two sentences:\n- one\n- two");
  // For a Japanese word, Enter picks how it is written.
  await reply.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(reply).toHaveValue(/- two$/);
  await page.keyboard.press("Enter");
  await expect(reply).toBeHidden();

  type Thread = { body: string; anchor: { quote: string }; replies: { body: string }[] };
  const { annotations } = await atelier.api<{ annotations: Thread[] }>(`/artifacts/${slug}/annotations`);
  expect(annotations).toMatchObject([{ body: "Shorten this.", replies: [{ body: "Two sentences:\n- one\n- two" }] }]);
  expect(annotations[0]!.anchor.quote).toMatch(/^Paragraph 1 .*…$/s);
});
