import { type Page } from "@playwright/test";
import { expect, test } from "./atelier.js";

// The browser waits longer between its attempts the longer the server is away.
test.describe.configure({ timeout: 60_000 });
const WHEN_BACK = { timeout: 40_000 };

/** Opens a document to edit it, with the cursor at its end. */
async function edit(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
}

test("text typed while the server is away is saved once it is back", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Notes\n\n");
  await edit(page, `${atelier.url}/a/${slug}`);
  await page.keyboard.type("Before.");
  await expect.poll(() => atelier.textOf(slug)).toContain("Before.");
  await atelier.stop();
  await page.keyboard.type(" During.");
  await expect(page.getByRole("status").getByText("Offline")).toBeVisible();
  await atelier.start();
  await expect.poll(() => atelier.textOf(slug), WHEN_BACK).toContain("Before. During.");
  await page.keyboard.type(" After.");
  await expect.poll(() => atelier.textOf(slug)).toContain("Before. During. After.");
});

test("text typed while the server is away survives closing the tab", async ({ atelier, page, context }) => {
  const slug = await atelier.add("markdown", "# Notes\n\n");
  await edit(page, `${atelier.url}/a/${slug}`);
  await atelier.stop();
  await page.keyboard.type("Kept for later.");
  await expect(page.locator(".cm-content")).toContainText("Kept for later.");
  await page.close();
  await atelier.start();
  const again = await context.newPage();
  await again.goto(`${atelier.url}/a/${slug}`);
  await expect(again.locator("article")).toContainText("Kept for later.", WHEN_BACK);
  await expect.poll(() => atelier.textOf(slug), WHEN_BACK).toContain("Kept for later.");
});

test("two people and an agent can write at the same time", async ({ atelier, page, context }) => {
  const slug = await atelier.add("markdown", "# Notes\n\nOne: \n\nTwo: \n\nThree: \n");
  const other = await context.newPage();
  for (const tab of [page, other]) await edit(tab, `${atelier.url}/a/${slug}`);
  const write = async (tab: Page, line: string, words: string) => {
    await tab.locator(".cm-line", { hasText: line }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.type(words, { delay: 20 });
  };
  await Promise.all([
    write(page, "One:", " written by the first person"),
    write(other, "Two:", " written by the second person"),
    atelier.api(`/artifacts/${slug}/patch`, "POST", {
      edits: [{ oldStr: "Three: ", newStr: "Three: written by an agent" }],
    }),
  ]);
  for (const words of ["by the first person", "by the second person", "by an agent"]) {
    await expect.poll(() => atelier.textOf(slug)).toContain(words);
    for (const tab of [page, other]) await expect(tab.locator(".cm-content")).toContainText(words);
  }
});
