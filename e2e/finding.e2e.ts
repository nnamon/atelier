import { expect, longDocument, open, test } from "./atelier.js";

const search = "Search titles and text";
const titles = "main a[href*='/a/']";

test("a search is still there after Back and after a reload", async ({ atelier, page }) => {
  const found = await atelier.add("markdown", "# One\n\nA word that only two of them have: periwinkle.");
  await atelier.add("html", "<h1>Two</h1><p>Another periwinkle.</p>");
  await atelier.add("markdown", "# Three\n\nNothing of the kind.");
  await page.goto(`${atelier.url}/all`);
  const box = page.getByPlaceholder(search);
  await box.fill("periwinkle");
  await expect(page.locator(titles)).toHaveCount(2);
  await page.getByLabel("Filter by type").selectOption("markdown");
  await expect(page.locator(titles)).toHaveCount(1);

  await page.getByRole("link", { name: found, exact: true }).click();
  await expect(page.locator("article")).toContainText("periwinkle");
  await page.goBack();
  await expect(box).toHaveValue("periwinkle");
  await expect(page.locator(titles)).toHaveCount(1);
  await page.reload();
  await expect(box).toHaveValue("periwinkle");
  await expect(page.getByLabel("Filter by type")).toHaveValue("markdown");
  await expect(page.locator(titles)).toHaveCount(1);
});

test("a search stays in the project it was made in", async ({ atelier, page }) => {
  for (const project of ["harbour", "orchard"]) {
    await atelier.add("markdown", `# In ${project}\n\nBoth have a cormorant.`, { project });
    await atelier.add("markdown", `# Also in ${project}`, { project });
  }
  const box = page.getByPlaceholder(/^Search/);
  const projects = page.getByRole("navigation", { name: "Projects" });
  const cards = page.getByRole("region", { name: "Artifacts" }).locator("a[href*='/a/']");
  await page.goto(`${atelier.url}/p/harbour`);
  await box.fill("cormorant");
  await expect(cards).toHaveCount(1);
  await projects.getByRole("link", { name: "orchard" }).click();
  await expect(box).toHaveValue("");
  await expect(cards).toHaveCount(2);
  await page.goBack();
  await expect(box).toHaveValue("cormorant");
  await expect(cards).toHaveCount(1);
});

test("nothing is left out of a list without a word", async ({ atelier, page }) => {
  for (let i = 0; i < 201; i++) await atelier.add("markdown", `# Tern ${i}\n\nSandpiper`);
  await page.goto(atelier.url);
  await expect(page.getByRole("heading", { name: "Recent" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("sandpiper");
  await page.getByRole("option", { name: "See all 201 matches in the library" }).click();
  await expect(page).toHaveURL(`${atelier.url}/all`);
  await expect(page.getByPlaceholder(search)).toHaveValue("sandpiper");
  await expect(page.locator(titles)).toHaveCount(200);
  await expect(page.getByText("These are the best 200 of 201 matches.")).toBeVisible();
});

test("a search says so when the server can't be reached", async ({ atelier, page }) => {
  await atelier.add("markdown", "# Heron");
  await page.goto(`${atelier.url}/all`);
  await expect(page.locator(titles).first()).toBeVisible();
  await page.route("**/api/artifacts?*", (route) => route.abort());
  await page.getByPlaceholder(search).fill("heron");
  await expect(page.getByText("Can't reach the server, so only titles were searched.")).toBeVisible();
});

test("the outline shows where somebody is in a document with many headings", async ({ atelier, page }) => {
  const text = await open(page, `${atelier.url}/a/${await atelier.add("markdown", longDocument())}`);
  await page.keyboard.press("End");
  await expect(text.getByText(/^Paragraph 60 /)).toBeInViewport();
  const outline = page.getByRole("navigation", { name: "Outline" });
  const marks = outline.locator(".md-outline-ticks > span");
  await expect(marks).toHaveCount(32);
  // The last few parts are all on screen, and the first of them counts.
  await expect(outline.locator(".md-outline-ticks > span:nth-child(n + 28)[data-current='true']")).toHaveCount(1);
  const { x, y } = (await marks.first().boundingBox())!;
  await page.mouse.move(x + 2, y + 1);
  await expect(outline.locator(".md-outline-item[data-current='true']")).toBeInViewport();
});

test("a half-written reply in the inbox survives a reload", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Commented");
  await atelier.api(`/artifacts/${slug}/annotations`, "POST", { body: "What about this?", authorLabel: "Agent" });
  await page.goto(`${atelier.url}/inbox`);
  const reply = page.getByPlaceholder("Reply").first();
  await reply.fill("Half an answer");
  await page.reload();
  await expect(reply).toHaveValue("Half an answer");
});

test("every change in a very long file can be reached", async ({ atelier, page }) => {
  const lines = Array.from({ length: 45_000 }, (_, i) => `Line ${i}.`);
  const slug = await atelier.add("markdown", lines.join("\n"));
  await atelier.update(slug, lines.map((line, i) => (i === 3 || i === 44_000 ? `${line} Changed.` : line)).join("\n"));
  await open(page, `${atelier.url}/a/${slug}`);
  await page.getByTitle("Version history").click();
  await page.getByRole("button", { name: "2 saves" }).click();
  await page.getByTitle("See what changed from v1 to v2").click();
  const changes = page.getByTestId("revision-diff-view");
  await expect(changes.getByText("1 / 2 changes")).toBeVisible();
  await expect(changes.getByText("Line 3. Changed.")).toBeInViewport();
  await expect(changes.getByRole("button", { name: "Show more (25,000 lines left)" })).toBeAttached();
  await page.keyboard.press("j");
  await expect(changes.getByText("2 / 2 changes")).toBeVisible();
  await expect(changes.getByText("Line 44000. Changed.")).toBeInViewport();
});

test("an address leads to its project or artifact however it is written", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Plover", { project: "Sea Birds" });
  for (const written of ["Sea%20Birds", "sea%20birds", "SEA-BIRDS"]) {
    await page.goto(`${atelier.url}/p/${written}`);
    await expect(page).toHaveURL(`${atelier.url}/p/sea-birds`);
    await expect(page.getByRole("region", { name: "Artifacts" }).getByRole("link", { name: slug })).toBeVisible();
  }
  await open(page, `${atelier.url}/a/${slug.toUpperCase()}`);
});

test("a link to something in the trash offers to take it out", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Plover");
  await atelier.api(`/artifacts/${slug}`, "DELETE");
  await page.goto(`${atelier.url}/a/${slug}`);
  await expect(page.getByText("This artifact is in Trash")).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.locator("article")).toContainText("Plover");
});

test("a menu answers to the arrow keys and to Escape", async ({ atelier, page }) => {
  await atelier.add("markdown", "# One", { title: "With a menu" });
  await page.goto(`${atelier.url}/all`);
  const button = page.getByRole("button", { name: "Actions for With a menu" });
  await button.focus();
  await page.keyboard.press("Enter");
  const entries = page.getByRole("menuitem");
  await expect(entries.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entries.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(entries.first()).toBeHidden();
  await expect(button).toBeFocused();
});
