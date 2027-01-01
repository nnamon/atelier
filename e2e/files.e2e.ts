import { truncate, writeFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import { expect, open, test } from "./atelier.js";

/** A minute of silence as a WAV file. */
function recording(): Buffer {
  const perSecond = 8000;
  const file = Buffer.alloc(44 + 60 * perSecond, 128);
  file.write("RIFF____WAVEfmt ");
  file.writeUInt32LE(file.length - 8, 4);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(perSecond, 24);
  file.writeUInt32LE(perSecond, 28);
  file.writeUInt16LE(1, 32);
  file.writeUInt16LE(8, 34);
  file.write("data", 36);
  file.writeUInt32LE(file.length - 44, 40);
  return file;
}

/** Drops a file on an element. Returns whether the browser is left to open it, which it does in place of the whole tab. */
function drop(target: Locator, name: string): Promise<boolean> {
  return target.evaluate((el, name) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["x"], name, { type: "image/png" }));
    const { left, top } = el.getBoundingClientRect();
    const place = { clientX: left + 5, clientY: top + 5 };
    const event = new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true, ...place });
    return el.dispatchEvent(event);
  }, name);
}

for (const [view, where] of [["a", "in the studio"], ["s", "on its public page"]]) {
  test(`a page can jump in a recording and read parts of files ${where}`, async ({ atelier, page }) => {
    const slug = await atelier.add("html", `<p>A talk</p><audio src="talk.wav" controls></audio>`);
    await atelier.api(`/artifacts/${slug}/assets`, "POST", { filename: "talk.wav", base64: recording().toString("base64") });
    const text = await open(page, `${atelier.url}/${view}/${slug}`);
    const audio = text.locator("audio");
    await expect(audio).toHaveJSProperty("duration", 60);
    await audio.evaluate((el: HTMLAudioElement) => (el.currentTime = 40));
    await expect(audio).toHaveJSProperty("seeking", false);
    await expect(audio).toHaveJSProperty("currentTime", 40);

    const read = await text.evaluate(async () => {
      const part = await fetch("talk.wav", { headers: { Range: "bytes=8-11" } });
      const head = await fetch("talk.wav", { method: "HEAD" });
      return [part.status, part.headers.get("content-range"), await part.text(), head.headers.get("content-length"), await head.text()];
    });
    expect(read).toEqual([206, "bytes 8-11/480044", "WAVE", "480044", ""]);
  });
}

test("several files are uploaded at once, and one that is too large doesn't stop the others", async ({ atelier, page }, info) => {
  const files = ["one.txt", "large.bin", "two.txt"].map((name) => info.outputPath(name));
  for (const file of files) await writeFile(file, "x");
  await truncate(files[1]!, 51 * 1024 * 1024);
  const slug = await atelier.add("markdown", "# Guide", { project: "uploads" });
  const upload = async (place: Locator) => {
    await place.locator("input[type=file]").setInputFiles(files);
    await expect(page.getByText("large.bin: File too large (51 MB). Maximum file size is 50 MB.")).toBeVisible();
    await expect(page.getByText("Added 2 files")).toBeVisible();
  };
  await page.goto(`${atelier.url}/p/uploads`);
  const shared = page.getByRole("region", { name: "Shared files" });
  await upload(shared);
  await expect(shared.getByText(/^(one|two)\.txt$/)).toHaveCount(2);

  await open(page, `${atelier.url}/a/${slug}`);
  await page.keyboard.press("r");
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await upload(page.getByText("Upload files for this artifact").locator(".."));
  await expect(page.getByRole("link", { name: /^(one|two)\.txt$/ })).toHaveCount(2);
});

test("a file that is dropped beside its target doesn't open in place of the app", async ({ atelier, page }) => {
  const document = await open(page, `${atelier.url}/a/${await atelier.add("markdown", "# A document")}`);
  expect(await drop(document.getByRole("heading"), "sun.png")).toBe(false);
  for (const view of ["a", "s"]) {
    const text = await open(page, `${atelier.url}/${view}/${await atelier.add("html", "<p>A page</p><input type=file>")}`);
    expect(await drop(text.locator("p"), "sun.png")).toBe(false);
    // There the browser does the right thing.
    expect(await drop(text.locator("input"), "sun.png")).toBe(true);
  }
});

test("files dropped into a text are uploaded, and named where they were dropped", async ({ atelier, page }) => {
  const slug = await atelier.add("markdown", "# A document\n\nWords.");
  await open(page, `${atelier.url}/a/${slug}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const heading = page.locator(".cm-line").first();
  await expect(heading).toContainText("A document");
  for (const name of ["Sun & moon.png", "Größe.png"]) expect(await drop(heading, name)).toBe(false);
  const names = ["![Sun & moon.png](Sun%20&%20moon.png)", "![Größe.png](Gr%C3%B6%C3%9Fe.png)"];
  for (const name of names) await expect.poll(() => atelier.textOf(slug)).toContain(name);
  expect((await atelier.textOf(slug)).split("\n")[2]).toBe("Words.");
});
