import { type Locator } from "@playwright/test";
import { expect, open, test } from "./atelier.js";

const WORD = "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft";
const LINK = "https://example.com/reports/2026/northern-test-site/second-edition?view=full&section=outlet-temperature";
const TITLE = "Quarterly cooling report for the northern test site, second edition with all corrections of the review board";
const WHO = "Release engineering assistant for the northern region";
const FILE = "a-folder/with-another-folder/and-a-long-file-name-that-does-not-end.ts";
const PROJECT = "Northern test site and everything that belongs to it, including the second edition";
const TAGS = ["cooling", "a-rather-long-tag-that-somebody-made-up", "north", "second-edition"];
const REMARK = `The pumps held their pressure on all days except the ones listed below: ${WORD}, see ${LINK}`;
const DOCUMENT = `# ${TITLE}

${REMARK}

| Pump station | Pressure in the second week | Outlet temperature | Remarks |
|---|---|---|---|
| North one | 4.2 bar | 18 degrees | ${REMARK} |

\`\`\`typescript
const pressure = readings.map((r) => r.bar).filter((bar) => bar > 4).reduce((sum, bar) => sum + bar, 0) / readings.length;
\`\`\`

> [!WARNING] ${TITLE}
> ${REMARK}

## ${WORD}

- ${REMARK}
  - ${WORD}
`;

const REMARK_ON_PAGE = { anchor: { type: "general" }, body: REMARK, authorLabel: WHO };

/**
 * Texts that nobody can read, not even by scrolling: they are under something else, outside the window, or cut off
 * without three dots.
 */
const unreadable = (root: Locator) =>
  root.evaluate((root) => {
    const faults = new Set<string>();
    const isOpaque = (el: Element) => {
      const { backgroundColor, backgroundImage } = getComputedStyle(el);
      const alpha = /rgba\(.*, ([\d.]+)\)/.exec(backgroundColor)?.[1] ?? 1;
      const isSolid = Number(alpha) > 0.5 || backgroundImage !== "none" || el.matches("img, canvas, iframe");
      return isSolid && el.checkVisibility({ opacityProperty: true });
    };
    /** What is wrong with the text at this point, if anything. */
    const faultAt = (el: Element, x: number, y: number): string | undefined => {
      for (let box: Element | null = el; box; box = box.parentElement) {
        const { overflowX, overflowY, textOverflow, webkitLineClamp, position } = getComputedStyle(box);
        const { left, right, top, bottom } = box.getBoundingClientRect();
        const isBeside = x < left - 1 || x > right + 1;
        const isAbove = y < top - 1 || y > bottom + 1;
        const overflow = isBeside ? overflowX : overflowY;
        if ((isBeside || isAbove) && overflow !== "visible") {
          if (/auto|scroll/.test(overflow) || textOverflow === "ellipsis" || webkitLineClamp !== "none") return;
          return "cut off";
        }
        if (position === "fixed") break;
      }
      if (x < 0 || x > innerWidth) return "outside the window";
      for (const over of document.elementsFromPoint(x, y)) {
        if (over.contains(el) || el.contains(over)) return;
        if (isOpaque(over)) return `under ${over.localName}.${over.className}`;
      }
      return;
    };

    const range = document.createRange();
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      const el = text.parentElement!;
      if (!text.data.trim() || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (el.closest("style, script, svg, .sr-only, [aria-hidden=true]")) continue;
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      range.selectNodeContents(text);
      for (const { left, right, top, width, height } of range.getClientRects()) {
        if (width < 4 || height < 4) continue;
        for (const x of [left + 3, (left + right) / 2, right - 3]) {
          const fault = faultAt(el, x, top + height / 2);
          if (fault) faults.add(`"${text.data.trim().slice(0, 40)}" is ${fault}`);
        }
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) faults.add("The page is wider than the window");
    return [...faults];
  });

const WINDOWS = { "a laptop": { width: 1280, height: 800 }, "a phone": { width: 390, height: 844 } };

for (const [device, viewport] of Object.entries(WINDOWS)) {
  test.describe(`on ${device}, everything can be read with long names and words`, () => {
    test.use({ viewport, hasTouch: device === "a phone" });
    const everything = { title: TITLE, project: PROJECT, tags: TAGS, authorLabel: WHO, files: { [FILE]: "a" } };

    test("in the library", async ({ atelier, page }) => {
      const slug = await atelier.add("markdown", DOCUMENT, everything);
      await atelier.add("html", REMARK, { ...everything, title: WORD });
      await atelier.api(`/artifacts/${slug}/annotations`, "POST", REMARK_ON_PAGE);
      const { artifact } = await atelier.api<{ artifact: { project: string } }>(`/artifacts/${slug}`);
      for (const path of ["/", "/all", "/inbox", `/p/${artifact.project}`]) {
        await page.goto(atelier.url + path);
        await expect(page.getByText(TITLE).first()).toBeVisible();
        expect(await unreadable(page.locator("body")), path).toEqual([]);
      }
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type("cooling");
      const palette = page.getByRole("dialog");
      await expect(palette.getByText(TITLE).first()).toBeVisible();
      expect(await unreadable(palette), "search").toEqual([]);
    });

    test("in a document and its source", async ({ atelier, page }) => {
      const slug = await atelier.add("markdown", DOCUMENT, everything);
      for (const section of ["s", "a"]) {
        await open(page, `${atelier.url}/${section}/${slug}`);
        expect(await unreadable(page.locator("body")), section).toEqual([]);
      }
      for (const key of ["e", "c"]) {
        await page.locator("body").press(key);
        await expect(page.locator(".cm-content")).toContainText("Pump station");
        expect(await unreadable(page.locator("body")), key).toEqual([]);
        await page.locator("body").press(key);
      }
    });

    test("in the panel and the dialogs of an artifact", async ({ atelier, page }) => {
      const slug = await atelier.add("markdown", DOCUMENT, everything);
      await atelier.api(`/artifacts/${slug}/annotations`, "POST", REMARK_ON_PAGE);
      await atelier.api(`/artifacts/${slug}/kv/${WORD}`, "PUT", { value: REMARK });
      await atelier.api(`/artifacts/${slug}`, "PUT", { files: { "b.ts": "b" }, message: TITLE, authorLabel: WHO });
      await open(page, `${atelier.url}/a/${slug}`);
      const panel = page.locator("aside");
      if (await panel.isHidden()) await page.keyboard.press("r");
      for (const tab of ["Comments 1", "History", "Files", "Data", "Details"]) {
        await panel.getByRole("button", { name: tab, exact: true }).click();
        expect(await unreadable(panel), tab).toEqual([]);
      }
      await page.getByRole("button", { name: "Close panel" }).click();
      await page.getByRole("button", { name: "Share" }).first().click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      expect(await unreadable(dialog), "Share").toEqual([]);
    });
  });
}

test("the tab of the open file is in sight among many", async ({ atelier, page }) => {
  const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`assets/number-${i}.js`, `// ${i}`]));
  const slug = await atelier.add("html", "<h1>Many files</h1>", { files });
  await page.goto(`${atelier.url}/a/${slug}`);
  await page.getByRole("button", { name: "Code", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("Many files");
  await expect(page.getByRole("button", { name: "index.html" }).last()).toBeInViewport({ ratio: 1 });
});
