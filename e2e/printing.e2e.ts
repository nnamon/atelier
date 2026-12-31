import { type Page } from "@playwright/test";
import { expect, open, test } from "./atelier.js";

/** The width that text has on A4 between the margins. */
const PAPER = { width: 672, height: 1000 };
/** Instead of printing, it says in which colors it would have. */
const PRINTS = `<p>Some text</p>
<script>
  window.print = () => {
    dispatchEvent(new Event("beforeprint"));
    document.body.append("Printed in " + document.documentElement.dataset.theme + ". ");
    dispatchEvent(new Event("afterprint"));
  };
</script>`;

/** Shows what the browser would print. */
async function putOnPaper(page: Page): Promise<void> {
  await page.setViewportSize(PAPER);
  await page.emulateMedia({ media: "print" });
}

const widthOf = (page: Page) => page.evaluate(() => document.getElementById("root")!.scrollWidth);
const row = (cell: (column: number) => string) => `| ${Array.from({ length: 14 }, (_, i) => cell(i)).join(" | ")} |\n`;
const WIDE_TABLE = row((i) => `Column ${i}`) + row(() => "---") + row((i) => (i === 1 ? "A longer text, of several words" : `Value ${i}`));
const DIAGRAM = "```mermaid\ngraph LR; A[Start] --> B[End]\n```";

for (const section of ["a", "s"]) {
  test(`a web page at /${section}/ prints itself, in light colors`, async ({ atelier, page }) => {
    await page.addInitScript(() => localStorage.setItem("atelier_theme", "dark"));
    const text = await open(page, `${atelier.url}/${section}/${await atelier.add("html", PRINTS)}`);
    await page.keyboard.press("ControlOrMeta+p");
    await expect(text).toContainText("Printed in light.");
    await expect(text.locator("..")).toHaveAttribute("data-theme", "dark");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("ControlOrMeta+p");
    await expect(text).toContainText("Printed in light. Printed in light.");
    if (section === "s") return;
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Print or save as PDF" }).click();
    await expect(text).toContainText("Printed in light. Printed in light. Printed in light.");
  });
}

test("nothing of a document is cut off on paper", async ({ atelier, page }) => {
  const code = `\`\`\`js\nconst long = "${"x".repeat(300)}";\n\`\`\``;
  const lines = Array.from({ length: 400 }, (_, i) => `Line ${i}`).join("\n\n");
  await open(page, `${atelier.url}/a/${await atelier.add("markdown", `${WIDE_TABLE}\n${code}\n\n${lines}`)}`);
  await putOnPaper(page);
  expect(await widthOf(page)).toBeLessThanOrEqual(PAPER.width);
  await expect(page.getByRole("cell", { name: "Value 13" })).toBeInViewport();

  await page.emulateMedia({ media: "screen" });
  await page.keyboard.press("c");
  await expect(page.locator(".cm-content")).toContainText("Column 0");
  await expect(page.locator(".cm-content")).not.toContainText("Line 399");
  await putOnPaper(page);
  await expect(page.locator(".cm-content")).toContainText("Line 399");
});

test("a deck is on paper with everything on slides that nobody has opened", async ({ atelier, page }) => {
  const slides = ["# One", `# Two\n\n${DIAGRAM}`, "# Three\n\n$$\\frac{1}{2}$$", `# Four\n\n${WIDE_TABLE}`];
  await page.goto(`${atelier.url}/a/${await atelier.add("deck", slides.join("\n\n---\n\n"))}`);
  await expect(page.getByRole("heading", { name: "One" })).toBeVisible();
  const paper = page.locator(".print-slide");
  await expect(paper).toHaveCount(4);
  await expect(paper.nth(1).locator("svg")).toHaveCount(1);
  await expect(paper.nth(2).locator(".katex").first()).toBeAttached();
  await putOnPaper(page);
  await expect(page.getByRole("heading")).toHaveText(["One", "Two", "Three", "Four"]);
  expect(await widthOf(page)).toBeLessThanOrEqual(PAPER.width);
});

test("a drawing is shown whole, on screen and on paper", async ({ atelier, page }) => {
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="2000"><text x="2900" y="1990">Corner</text></svg>';
  await page.goto(`${atelier.url}/a/${await atelier.add("svg", drawing)}`);
  await expect(page.getByText("Corner")).toBeInViewport();
  await putOnPaper(page);
  await expect(page.getByText("Corner")).toBeInViewport();
});
