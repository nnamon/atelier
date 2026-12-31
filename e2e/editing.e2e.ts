import { type Page } from "@playwright/test";
import { edit, expect, longDocument, test } from "./atelier.js";

const UNDO = "ControlOrMeta+z";
const line = (page: Page, words: string) => page.locator(".cm-line", { hasText: words }).first();

test("the search of an editor finds and replaces what is far below the screen", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", `${longDocument("A zebra.")}\n\nThe last zebra.\n`);
  await edit(page, `${atelier.url}/a/${slug}`);
  const count = page.locator(".sp-search-count");
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("zebra");
  await expect(count).toHaveText("1 of 2");
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("2 of 2");
  await expect(line(page, "The last zebra.")).toBeInViewport();
  await page.getByLabel("Replace with").fill("lion");
  await page.getByRole("button", { name: "Replace all" }).click();
  await expect.poll(() => atelier.textOf(slug)).toMatch(/A lion\.[^]*The last lion\./);
  await page.keyboard.press(UNDO);
  await expect.poll(() => atelier.textOf(slug)).toMatch(/A zebra\.[^]*The last zebra\./);
});

test("undo takes back what somebody typed, also from another view, and nothing that others wrote", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Notes\n\nMine:\n\nTheirs:\n");
  await edit(page, `${atelier.url}/a/${slug}`);
  await line(page, "Mine:").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  await expect.poll(() => atelier.textOf(slug)).toContain("Mine: one");
  await atelier.api(`/artifacts/${slug}/patch`, "POST", { edits: [{ oldStr: "Theirs:", newStr: "Theirs: two" }] });
  await expect(line(page, "Theirs:")).toHaveText("Theirs: two");

  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await line(page, "# Notes").click();
  await page.keyboard.press(UNDO);
  await expect.poll(() => atelier.textOf(slug)).toBe("# Notes\n\nMine:\n\nTheirs: two\n");
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await expect.poll(() => atelier.textOf(slug)).toBe("# Notes\n\nMine: one\n\nTheirs: two\n");
});

test("Tab, bold and italic do what they do in other editors", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Notes\n\n- one\n- two\n\nword\n");
  await edit(page, `${atelier.url}/a/${slug}`);
  const press = async (key: string, expected: string) => {
    await page.keyboard.press(key);
    await expect.poll(() => atelier.textOf(slug), key).toBe(`# Notes\n\n${expected}\n`);
  };
  await line(page, "two").click();
  await press("Tab", "- one\n  - two\n\nword");
  await press("Shift+Tab", "- one\n- two\n\nword");
  await line(page, "word").dblclick();
  await press("ControlOrMeta+b", "- one\n- two\n\n**word**");
  await press("ControlOrMeta+b", "- one\n- two\n\nword");
  await press("ControlOrMeta+i", "- one\n- two\n\n*word*");
  // Somebody without a mouse has to get out again. The first Escape ends the selection.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(page.locator(".cm-content")).not.toBeFocused();
});

const DRAWN = `# Drawn

| Name | Value |
| --- | --- |
| cell | 1 |

Below a table

$$
x^2
$$

Below a formula

---

Below a rule

\`\`\`mermaid
graph LR
  A --> B
\`\`\`

Below a diagram

> [!NOTE]
> A callout

Below a callout
`;

test("a click in the Edit view lands where the mouse is, also below what is drawn", async ({ atelier, page }) => {
  await page.setViewportSize({ width: 1280, height: 1600 });
  const slug = await atelier.add("markdown", DRAWN);
  const text = await edit(page, `${atelier.url}/a/${slug}`);
  await expect(text.locator("svg .node").first()).toBeVisible();
  for (const words of DRAWN.match(/^Below .+$/gm)!) {
    await line(page, words).click({ position: { x: 1, y: 8 } });
    await page.keyboard.type("Right ");
    await expect.poll(() => atelier.textOf(slug)).toBe(DRAWN.replace(words, `Right ${words}`));
    await page.keyboard.press(UNDO);
    await expect.poll(() => atelier.textOf(slug)).toBe(DRAWN);
  }
});

test("a selection goes over a table without moving anything", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", DRAWN);
  await edit(page, `${atelier.url}/a/${slug}`);
  await line(page, "Drawn").click();
  const [above, below] = [line(page, "Drawn"), line(page, "Below a table")];
  const from = (await above.boundingBox())!;
  const to = (await below.boundingBox())!;
  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 1, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x + 1, to.y + 8, { steps: 5 });
  expect(await below.boundingBox()).toEqual(to);
  await page.mouse.up();
  await page.keyboard.press("Backspace");
  await expect.poll(() => atelier.textOf(slug)).toMatch(/^(# )?Below a table/);
  await page.keyboard.press(UNDO);
  await expect.poll(() => atelier.textOf(slug)).toBe(DRAWN);
});

const WORDS = "the volume keeps **every version** of a *document* so that `nobody` loses [some text](https://example.com) when a server restarts".split(" ");
const WRAPPED = Array.from({ length: 12 }, (_, i) => `${["", "- ", "> ", "## "][i % 4]}Block ${i}: ${[...WORDS.slice(i), ...WORDS, ...WORDS].join(" ")}`);

/** The word that each line of a text starts with, for every block. */
const lineStarts = (page: Page, blocks: string) =>
  page.locator(blocks).evaluateAll((elements) => {
    const range = document.createRange();
    return elements
      .filter((el) => /Block \d/.test(el.textContent!) && !el.querySelector("p"))
      .map((el) => {
        const starts: string[] = [];
        const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let bottom = 0;
        while (texts.nextNode()) {
          const text = texts.currentNode as Text;
          for (const { 0: word, index } of text.data.matchAll(/\w+/g)) {
            range.setStart(text, index);
            range.setEnd(text, index + 1);
            const box = range.getBoundingClientRect();
            if (box.top < bottom) continue;
            starts.push(word);
            bottom = box.bottom - 4;
          }
        }
        return starts.join(" … ");
      });
  });

test("lines break at the same words in the Edit view as in the Reading view", async ({ atelier, page }) => {
  await page.setViewportSize({ width: 900, height: 3000 });
  await page.goto(`${atelier.url}/a/${await atelier.add("markdown", `# Wrapped\n\n${WRAPPED.join("\n\n")}\n`)}`);
  await expect(page.locator("article")).toContainText("Block 11");
  const read = await lineStarts(page, "article :is(p, li, h2)");
  expect(read).toHaveLength(WRAPPED.length);
  await page.keyboard.press("e");
  await expect(line(page, "Block 11")).toBeVisible();
  await expect.poll(() => lineStarts(page, ".cm-line")).toEqual(read);
});

/** What covers the cursor, if anything does. */
const coverOfCursor = (page: Page) =>
  page.evaluate(() => {
    const { left, top, bottom } = document.querySelector(".cm-cursor-primary")!.getBoundingClientRect();
    if (top < 0 || bottom > innerHeight) return "It is off the screen";
    const cover = document.elementsFromPoint(left, top + 2).find((el) => getComputedStyle(el).pointerEvents !== "none");
    return cover?.closest(".cm-editor") ? null : `Under ${cover?.className}`;
  });

test("the cursor never goes under a bar", async ({ atelier, page }) => {
  await edit(page, `${atelier.url}/a/${await atelier.add("markdown", longDocument())}`);
  await line(page, "Part 1").click();
  for (const [key, times] of [["ArrowDown", 20], ["PageDown", 4], ["ArrowUp", 30], ["PageUp", 5]] as const) {
    for (let i = 1; i <= times; i++) {
      await page.keyboard.press(key);
      await expect.poll(() => coverOfCursor(page), `${key}, press ${i}`).toBeNull();
    }
  }
});

test("typing beside a large document doesn't wait for it", async ({ atelier, page }) => {
  const paragraph = "A paragraph with **bold** words, `code` and [a link](https://example.com).";
  const slug = await atelier.add("markdown", `# Large\n\nStart:\n\n${Array(8_000).fill(paragraph).join("\n\n")}\n`);
  await edit(page, `${atelier.url}/a/${slug}`, "Split");
  const article = page.locator("article");
  await expect(article).toContainText("Start:");
  const changes = await article.evaluateHandle((el) => {
    const seen: number[] = [];
    new MutationObserver(() => seen.push(performance.now())).observe(el, { childList: true, characterData: true, subtree: true });
    return seen;
  });
  await line(page, "Start:").click();
  await page.keyboard.press("End");
  const words = " typed at once, although all of it has to be drawn again";
  await page.keyboard.type(words, { delay: 20 });
  await expect(article).toContainText(`Start:${words}`);
  expect(await changes.evaluate((seen) => seen.length)).toBeLessThan(words.length / 2);
});

test("a diagram stays while somebody types in it, and changes once it is right again", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# Chart\n\n```mermaid\nflowchart LR\n  A[One] --> B[Two]\n```\n");
  await edit(page, `${atelier.url}/a/${slug}`, "Split");
  const boxes = page.locator("article svg .node");
  await expect(boxes).toHaveText(["One", "Two"]);
  const shown = await page.evaluateHandle(() => {
    const seen = new Set<number>();
    const look = () => {
      seen.add(document.querySelectorAll("article svg .node").length);
      requestAnimationFrame(look);
    };
    look();
    return seen;
  });
  await line(page, "B[Two]").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("B --> C[Three]", { delay: 30 });
  await expect(boxes).toHaveText(["One", "Two", "Three"]);
  expect(await shown.evaluate((seen) => Math.min(...seen))).toBe(2);
});
