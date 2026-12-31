import { type Page } from "@playwright/test";
import { expect, fakeOtherSites, longPage, open, scrollDown, test } from "./atelier.js";

const bar = (page: Page) => page.locator("header");
const frameTop = async (page: Page) => (await page.locator("[data-stage]").boundingBox())!.y;
/** Says how often it was opened, going by what it stored. */
const COUNTER = `<p>Visit <b></b></p>
<script>
  localStorage.visits = Number(localStorage.visits ?? 0) + 1;
  document.querySelector("b").textContent = localStorage.visits;
</script>`;

for (const section of ["a", "s"]) {
  test.describe(`a web page at /${section}/`, () => {
    test("is never under the bar at its own top", async ({ atelier, page }) => {
      const menu = '<nav style="position: sticky; top: 0">Its own menu</nav>';
      const text = await open(page, `${atelier.url}/${section}/${await atelier.add("html", longPage(menu))}`);
      await scrollDown(page, text);
      const { y, height } = (await bar(page).boundingBox())!;
      expect((await text.locator("nav").boundingBox())!.y).toBeGreaterThanOrEqual(y + height);
    });

    test("gets the room of the bar while somebody reads", async ({ atelier, page }) => {
      const text = await open(page, `${atelier.url}/${section}/${await atelier.add("html", longPage())}`);
      await expect.poll(() => frameTop(page)).toBe(0);
      expect((await text.locator("h1").boundingBox())!.y).toBeGreaterThan(40);
      await scrollDown(page, text);
      await expect(bar(page)).not.toBeInViewport();
      await page.mouse.move(640, 300);
      await page.mouse.move(640, 3, { steps: 3 });
      await expect(bar(page)).toBeInViewport();
    });

    test("keeps what it stores, apart from every other page", async ({ atelier, page }) => {
      const other = await atelier.add("html", COUNTER);
      const slug = await atelier.add("html", `${COUNTER}<a href="/${section}/${other}">The other</a>`);
      const text = await open(page, `${atelier.url}/${section}/${slug}`);
      await expect(text).toContainText("Visit 1");
      await page.reload();
      await expect(text).toContainText("Visit 2");
      await text.getByRole("link").click();
      await expect(page).toHaveURL(`${atelier.url}/${section}/${other}`);
      await expect(text).toContainText("Visit 1");
      await page.goBack();
      await expect(text).toContainText("Visit 3");
    });

    test("can copy, ask, offer a file, take a form, and reload itself", async ({ atelier, page }) => {
      const text = await open(
        page,
        `${atelier.url}/${section}/${await atelier.add(
          "html",
          `${COUNTER}
          <button onclick="navigator.clipboard.writeText('Copied words').then(() => (this.textContent = 'Done'))">Copy</button>
          <button onclick="this.textContent = confirm('Really?') ? 'Yes' : 'No'">Ask</button>
          <a download="table.csv" href="data:text/csv,a,b">Download</a>
          <button onclick="location.reload()">Again</button>
          <form><input name="q" aria-label="Words"><button>Send</button></form>`
        )}`
      );
      const button = (name: string) => text.getByRole("button", { name });
      const words = text.getByLabel("Words");

      await button("Copy").click();
      await expect(button("Done")).toBeVisible();
      await words.click();
      await page.keyboard.press("ControlOrMeta+v");
      await expect(words).toHaveValue("Copied words");

      page.once("dialog", (dialog) => dialog.accept());
      await button("Ask").click();
      await expect(button("Yes")).toBeVisible();

      const download = page.waitForEvent("download");
      await text.getByRole("link", { name: "Download" }).click();
      expect((await download).suggestedFilename()).toBe("table.csv");

      await button("Send").click();
      await expect(words).toHaveValue("Copied words");
      await expect(text).toContainText("Visit 1");

      await button("Again").click();
      await expect(text).toContainText("Visit 2");
    });

    test("stays when somebody follows a link to another site, or to nothing", async ({ atelier, page, context }) => {
      await fakeOtherSites(context);
      const links = '<a href="https://example.com/there">Elsewhere</a> <a href="page-two.html">Page two</a>';
      const text = await open(page, `${atelier.url}/${section}/${await atelier.add("html", links)}`);
      const tab = page.waitForEvent("popup");
      await text.getByRole("link", { name: "Elsewhere" }).click();
      expect((await tab).url()).toBe("https://example.com/there");
      await text.getByRole("link", { name: "Page two" }).click();
      await expect(page.getByText("“page-two.html” isn't part of this artifact")).toBeVisible();
      await expect(text.getByRole("link")).toHaveCount(2);
    });

    test("says when a script fails", async ({ atelier, page, browserName }) => {
      const failing = "<p>Shown</p><script>throw new Error('Out of paint')</script>";
      const text = await open(page, `${atelier.url}/${section}/${await atelier.add("html", failing)}`);
      await expect(text).toContainText("Shown");
      // Safari keeps the reason to its console.
      await expect(page.getByText(browserName === "webkit" ? "A script failed" : "Out of paint")).toBeVisible();
    });
  });
}

const GAME = `<p>Pressed: <b></b></p>
<script>addEventListener("keydown", (e) => (document.querySelector("b").textContent += e.key))</script>`;

test("a page that answers to keys gets them, and the studio's own still work", async ({ atelier, page }) => {
  const text = await open(page, `${atelier.url}/a/${await atelier.add("html", GAME)}`);
  await page.keyboard.press("a");
  await expect(text).toContainText("Pressed: a");
  await expect(page.getByRole("button", { name: "Annotate" })).toHaveAttribute("data-active", "false");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("a new version takes over without an empty moment", async ({ atelier, page }) => {
  const slug = await atelier.add("html", "<p>Version one</p>");
  const words = (await open(page, `${atelier.url}/a/${slug}`)).locator("p");
  await expect(words).toHaveText("Version one");
  const fill = "document.querySelector('p').textContent = 'Version two'";
  await atelier.update(slug, `<p></p><script>setTimeout(() => (${fill}), 400)</script>`);
  const seen = new Set<string | null>();
  const look = async () => {
    const now = await words.textContent();
    seen.add(now);
    return now;
  };
  await expect.poll(look, { intervals: [20] }).toBe("Version two");
  expect([...seen]).toEqual(["Version one", "Version two"]);
});
