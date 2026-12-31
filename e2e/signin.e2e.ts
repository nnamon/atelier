import type { Page } from "@playwright/test";
import { expect, OWNER_SECRET, test } from "./atelier.js";

test.beforeEach(async ({ atelier }) => {
  await atelier.stop();
  await atelier.start("production");
});
test.afterEach(async ({ atelier }) => {
  await atelier.stop();
  await atelier.start();
});

async function signIn(page: Page): Promise<void> {
  await page.getByLabel("Owner secret").fill(OWNER_SECRET);
  // Firefox loses some clicks that come this soon after a page was opened.
  await page.keyboard.press("Enter");
}

test("whoever is not signed in any more can sign in where they are", async ({ atelier, page, context }) => {
  const slug = await atelier.add("markdown", "# Tides\n\nTwice a day.");
  await page.goto(atelier.url);
  await signIn(page);
  const link = page.getByRole("link", { name: slug }).first();
  await expect(link).toBeVisible();
  await context.clearCookies();
  await link.click();
  await signIn(page);
  await expect(page.locator("article")).toContainText("Twice a day.");
  expect(new URL(page.url()).pathname).toBe(`/a/${slug}`);
});

test("text typed after the sign-in ran out is saved once somebody signs in again", async ({ atelier, page, context }) => {
  test.setTimeout(60_000);
  const slug = await atelier.add("markdown", "# Notes\n\n");
  await page.goto(`${atelier.url}/a/${slug}`);
  await signIn(page);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await context.clearCookies();
  await atelier.stop();
  await atelier.start("production");
  await page.keyboard.type("Typed meanwhile.");
  const opened = context.waitForEvent("page");
  await page.getByRole("link", { name: "Signed out" }).click({ timeout: 20_000 });
  const other = await opened;
  await signIn(other);
  await expect(other.getByRole("link", { name: slug }).first()).toBeVisible();
  await page.bringToFront();
  await expect.poll(() => atelier.textOf(slug), { timeout: 30_000 }).toContain("Typed meanwhile.");
  await expect(page.getByRole("link", { name: "Signed out" })).toHaveCount(0);
});

test("whoever has the right secret but keeps no cookie is told why nothing happens", async ({ atelier, page }) => {
  // The server's answer, without its cookie.
  await page.route("**/api/auth/login", (route) => route.fulfill({ json: { ok: true, authenticated: true } }));
  await page.goto(atelier.url);
  await signIn(page);
  await expect(page.getByRole("alert")).toContainText("your browser refused the cookie");
});
