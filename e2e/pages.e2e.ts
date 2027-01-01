import { readFile, writeFile } from "node:fs/promises";
import { type Locator, type Page } from "@playwright/test";
import { expect, fakeOtherSites, longPage, open, scrollDown, test } from "./atelier.js";

const bar = (page: Page) => page.locator("header");
const frameTop = async (page: Page) => (await page.locator("[data-stage]").boundingBox())!.y;
/** Says how often it was opened, going by what it stored. */
const COUNTER = `<p>Visit <b></b></p>
<script>
  localStorage.visits = Number(localStorage.visits ?? 0) + 1;
  document.querySelector("b").textContent = localStorage.visits;
</script>`;

const SUN = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><circle cx="20" cy="15" r="9"/></svg>';
/** A page made of several files, as somebody would have it in a folder. */
const FOLDER = {
  "index.html": `<link rel="stylesheet" href="css/page.css">
    <p>Sum: <b></b></p><img src="sun.svg"><a href="table.csv" download>Table</a> <a href="notes.txt">Notes</a>
    <script src="js/ready.js" onload="document.title = 'Ready'"></script>
    <script type="module" src="./js/main.js"></script>
    <script type="module">import { seen } from "./js/seen.js"; seen.push("page"); window.seen = seen;</script>`,
  "css/page.css": `@import "more.css"; p { background: url(../sun.svg) }`,
  "css/more.css": "p { color: rgb(1, 2, 3) }",
  "js/ready.js": "window.isReady = true;",
  "js/main.js": `import { seen } from "./seen.js";
    seen.push("main");
    const { count } = await (await fetch("data.json")).json();
    const work = new Worker("js/work.js");
    work.onmessage = ({ data }) => (document.querySelector("b").textContent = data);
    work.postMessage(count);`,
  "js/seen.js": "export const seen = [];",
  "js/work.js": "onmessage = ({ data }) => postMessage(data + 2);",
  "data.json": '{ "count": 40 }',
  "table.csv": "a,b\n1,ü\n",
  "notes.txt": "Notes",
  "sun.svg": SUN,
};

async function expectDownload(page: Page, link: Locator, name: string, content: string): Promise<void> {
  const download = page.waitForEvent("download");
  await link.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(name);
  expect(await readFile(await file.path(), "utf8")).toBe(content);
}

/** Checks that a page made of `FOLDER` has found all of its files. */
async function expectWhole(page: Page, text: Locator): Promise<void> {
  await expect(text).toContainText("Sum: 42");
  await expect(text.locator("p")).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(text.locator("p")).toHaveCSS("background-image", /^url\("data:image\/svg/);
  await expect(text.locator("img")).toHaveJSProperty("naturalWidth", 40);
  const state = await text.evaluate(() => {
    const { isReady, seen } = window as unknown as { isReady: boolean; seen: string[] };
    return { title: document.title, isReady, seen };
  });
  // The scripts in the page and next to it have imported the same module.
  expect(state).toEqual({ title: "Ready", isReady: true, seen: ["main", "page"] });
  await expectDownload(page, text.getByRole("link", { name: "Table" }), "table.csv", FOLDER["table.csv"]);
  await expectDownload(page, text.getByRole("link", { name: "Notes" }), "notes.txt", "Notes");
  await expect(text).toContainText("Sum: 42");
}

for (const section of ["a", "s"]) {
  test.describe(`a web page at /${section}/`, () => {
    test("finds the files next to it by name", async ({ atelier, page }) => {
      const { "index.html": main, ...files } = FOLDER;
      const slug = await atelier.add("html", main, { files });
      await expectWhole(page, await open(page, `${atelier.url}/${section}/${slug}`));
    });

    test("says what it needs and can't have", async ({ atelier, page }) => {
      const see = async (html: string, message: string) => {
        await page.goto(`${atelier.url}/${section}/${await atelier.add("html", html)}`);
        await expect(page.getByText(message)).toBeVisible();
      };
      await see('<script src="js/gone.js"></script>', "Missing artifact file: js/gone.js");
      await see('<script type="module">import "./gone.js"</script>', "File not found: ./gone.js");
      const isBlocked = "Blocked by CSP: example.com is not allowed by ATELIER_ALLOWED_CDNS";
      await see('<script src="https://example.com/a.js"></script>', isBlocked);
      await see('<script>fetch("https://example.com/a")</script>', isBlocked);
    });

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
      const slug = await atelier.add("html", `${COUNTER}<a href="/a/${other}">The other</a>`);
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
      await expect(page.getByText("Cannot open “page-two.html” from this sandbox")).toBeVisible();
      await expect(text.getByRole("link")).toHaveCount(2);
    });

    test("says when a script fails", async ({ atelier, page, browserName }) => {
      const failing = "<p>Shown</p><script>throw new Error('Out of paint')</script>";
      const text = await open(page, `${atelier.url}/${section}/${await atelier.add("html", failing)}`);
      await expect(text).toContainText("Shown");
      // Safari keeps the reason to its console.
      await expect(page.getByText(browserName === "webkit" ? "Script error (check browser console for details)" : "Out of paint")).toBeVisible();
    });
  });
}

test("a page finds its files when it was downloaded and is opened from there", async ({ atelier, page }, testInfo) => {
  const { "index.html": main, ...files } = FOLDER;
  const slug = await atelier.add("html", main, { files });
  const copy = testInfo.outputPath("page.html");
  await writeFile(copy, await (await fetch(`http://127.0.0.1:${new URL(atelier.url).port}/api/artifacts/${slug}/export/html`)).text());
  await page.goto(`file://${copy}`);
  await expectWhole(page, page.locator("body"));
});

test("a project for Vite works as it is", async ({ atelier, page }) => {
  // React itself comes from another site, and tests do without those.
  const main = '<div id="root"></div><script type="module" src="/src/main.ts"></script>';
  const files = {
    "src/main.ts": `import "./index.css"; import sun from "./assets/sun.svg"; import { greet } from "./greet";
      document.querySelector<HTMLElement>("#root")!.innerHTML = \`<img src="\${sun}"><p>\${greet("Vite")}</p>\`;`,
    "src/greet.ts": "export const greet = (name: string): string => `Hello ${name}`;",
    "src/index.css": "p { color: rgb(1, 2, 3) }",
    "src/assets/sun.svg": SUN,
  };
  const text = await open(page, `${atelier.url}/a/${await atelier.add("html", main, { files })}`);
  await expect(text.locator("p")).toHaveText("Hello Vite");
  await expect(text.locator("p")).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(text.locator("img")).toHaveJSProperty("naturalWidth", 40);
});

for (const section of ["a", "s"]) {
  test(`a document at /${section}/ leads to the files next to it and to other artifacts`, async ({ atelier, page }) => {
    const files = { "sun.svg": SUN, "table.csv": FOLDER["table.csv"] };
    const other = await atelier.add("markdown", "# Another document");
    const links = `In [this table](./table.csv) and [this document](/a/${other}).`;
    const slug = await atelier.add("markdown", `# Sums\n\n![Sun](sun.svg)\n\n${links}`, { files });
    const text = await open(page, `${atelier.url}/${section}/${slug}`);
    await expect(text.getByRole("img", { name: "Sun" })).toHaveJSProperty("naturalWidth", 40);
    await expectDownload(page, text.getByRole("link", { name: "this table" }), "table.csv", FOLDER["table.csv"]);
    await text.getByRole("link", { name: "this document" }).click();
    await expect(page).toHaveURL(`${atelier.url}/${section}/${other}`);
    await expect(text).toContainText("Another document");
  });
}

for (const section of ["a", "s"]) {
  test(`links at /${section}/ open other artifacts at the address in use, whatever address they were written with`, async ({ atelier, page }) => {
    const other = `${section}/${await atelier.add("markdown", "# Another document")}`;
    const written = `http://localhost:${new URL(atelier.url).port}/${other}`;
    const inNewTab = `<a href="${written}" target="_blank">New tab</a>`;
    const texts = {
      markdown: `[Same tab](${written}) ${inNewTab}`,
      html: `<a href="${written}">Same tab</a> ${inNewTab} <button onclick="window.open('${written}')">Script</button>`,
    };
    for (const [kind, content] of Object.entries(texts)) {
      const text = await open(page, `${atelier.url}/${section}/${await atelier.add(kind as keyof typeof texts, content)}`);
      for (const name of kind === "html" ? ["New tab", "Script"] : ["New tab"]) {
        const tab = page.waitForEvent("popup");
        await text.getByText(name).click();
        await expect(await tab).toHaveURL(`${atelier.url}/${other}`);
        await (await tab).close();
      }
      // The browser's own menu can open it in another tab, or copy its address.
      await text.getByText("Same tab").click({ button: "right" });
      await expect(text.getByText("Same tab")).toHaveJSProperty("href", `${atelier.url}/${other}`);
      await page.keyboard.press("Escape");
      await text.getByText("Same tab").click();
      await expect(page).toHaveURL(`${atelier.url}/${other}`);
    }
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

test("the studio's keys are the same on a Cyrillic keyboard", async ({ atelier, page }) => {
  const text = await open(page, `${atelier.url}/a/${await atelier.add("html", "<p>Some text</p>")}`);
  await text.dispatchEvent("keydown", { key: "ф", keyCode: 65 });
  await expect(page.getByRole("button", { name: "Annotate" })).toHaveAttribute("data-active", "true");
  await page.locator("header").dispatchEvent("keydown", { key: "л", keyCode: 75, ctrlKey: true });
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

/** What the studio asks the server for from now on. */
function watchRequests(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) paths.push(pathname);
  });
  return paths;
}

const SAVER = `<p>Saved <b>0</b></p>
<script>
  let n = 0;
  setInterval(async () => {
    await atelier.storage.set("count", ++n);
    document.querySelector("b").textContent = n;
  }, 50);
</script>`;

test("what a page stores shows up in the panel, and loads nothing else again", async ({ atelier, page }) => {
  const slug = await atelier.add("html", SAVER);
  const text = await open(page, `${atelier.url}/a/${slug}`);
  const count = async () => Number(await text.locator("b").textContent());
  await expect.poll(count).toBeGreaterThan(5);

  const requests = watchRequests(page);
  await page.keyboard.press("r");
  await page.getByRole("button", { name: "Data", exact: true }).click();
  const stored = page.locator("pre");
  await expect.poll(async () => Number(await stored.textContent())).toBeGreaterThan((await count()) + 5);
  expect(requests.filter((path) => !/\/kv(\/count)?$/.test(path))).toEqual([]);
});

const LIST = `<p></p>
<script>
  const items = {};
  const show = () => (document.querySelector("p").textContent = JSON.stringify(items));
  const put = (key, value) => (atelier.storage.set(key, value), (items[key] = value), show());
  atelier.storage.onChange((key, value) => {
    if (value === undefined) delete items[key];
    else items[key] = value;
    show();
  });
  atelier.storage.list().then((all) => (Object.assign(items, all), show()));
</script>
<button onclick="for (let i = 1; i <= 40; i++) put('count', i)">Count</button>
<button onclick="put('tea', true)">Tea</button>
<button onclick="atelier.storage.delete('tea')">No tea</button>`;

test("two people who use a page at once see what the other one changes", async ({ atelier, page, context }) => {
  const url = `${atelier.url}/a/${await atelier.add("html", LIST)}`;
  const one = await open(page, url);
  const two = await open(await context.newPage(), url);
  await expect(one.locator("p")).toHaveText("{}");
  await expect(two.locator("p")).toHaveText("{}");
  await one.getByText("Count").click();
  await expect(two.locator("p")).toHaveText('{"count":40}');
  await two.getByText("Tea", { exact: true }).click();
  await expect(one.locator("p")).toHaveText('{"count":40,"tea":true}');
  await two.getByText("No tea").click();
  await expect(one.locator("p")).toHaveText('{"count":40}');
});

const VISITS = `<p></p>
<script>
  (async () => {
    const { visits = 0 } = await atelier.storage.list();
    await atelier.storage.set("visits", visits + 1);
    await atelier.storage.set("large", "x".repeat(300_000));
    document.querySelector("p").textContent = "Visit " + (await atelier.storage.get("visits"));
  })();
</script>`;

test("visitors of a shared page have a storage of their own, also where the browser keeps nothing", async ({ atelier, page, context }) => {
  const slug = await atelier.add("html", VISITS);
  await expect((await open(page, `${atelier.url}/s/${slug}`)).locator("p")).toHaveText("Visit 1");
  await expect((await open(page, `${atelier.url}/s/${slug}`)).locator("p")).toHaveText("Visit 2");

  const blocked = await context.newPage();
  await blocked.addInitScript(() => {
    const refuse = { get: () => { throw new DOMException("Access is denied", "SecurityError"); } };
    for (const name of ["localStorage", "sessionStorage", "indexedDB"]) Object.defineProperty(window, name, refuse);
  });
  await expect((await open(blocked, `${atelier.url}/s/${slug}`)).locator("p")).toHaveText("Visit 1");
});

test("a tab that nobody looks at waits with a new version until somebody does", async ({ atelier, page }) => {
  const slug = await atelier.add("html", "<p>Version one</p>");
  const words = (await open(page, `${atelier.url}/a/${slug}`)).locator("p");
  await expect(words).toHaveText("Version one");
  const turn = (visibilityState: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, visibilityState);

  await turn("hidden");
  const requests = watchRequests(page);
  for (const number of ["two", "three", "four"]) await atelier.update(slug, `<p>Version ${number}</p>`);
  await page.waitForTimeout(1_500);
  expect(requests).toEqual([]);
  await expect(words).toHaveText("Version one");
  await turn("visible");
  await expect(words).toHaveText("Version four");
  expect(requests.filter((path) => path.endsWith("/sandbox"))).toHaveLength(1);
});

test("a script can use what a scroll method returns as it always could", async ({ atelier, page }) => {
  // New browsers return a promise. React takes that for a clean-up, tries to call it, and leaves the page blank.
  const returned = "[scrollTo(0, 0), document.body.scrollTo(0, 0), document.body.scrollIntoView()].map(String)";
  const slug = await atelier.add("html", `<p></p><script>document.querySelector("p").textContent = ${returned}</script>`);
  const text = await open(page, `${atelier.url}/a/${slug}`);
  await expect(text.locator("p")).toHaveText("undefined,undefined,undefined");
});
