import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp, type AtelierAppContext } from "../src/app.js";
import { createSnapshot } from "../src/backup/store.js";
import { loadConfig } from "../src/config.js";
import { readImageInfo } from "../src/db/image.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function context(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "atelier-previews-"));
  const config = loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://atelier.test", ...env });
  const ctx = createAtelierApp(config);
  cleanups.push(() => {
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return Object.assign(ctx, { dir, config });
}

async function call(ctx: AtelierAppContext, method: string, path: string, body?: Uint8Array | object, headers: Record<string, string> = {}) {
  const isBytes = body instanceof Uint8Array;
  const res = await ctx.app.request(path, {
    method,
    headers: isBytes || !body ? headers : { "content-type": "application/json", ...headers },
    body: isBytes ? (body as BodyInit) : body && JSON.stringify(body),
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  let json: any = null;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {}
  return { status: res.status, headers: res.headers, bytes, body: json };
}

const bytesOf = (...parts: Array<string | number[]>) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** The start of a PNG: all that is read of it. `text` tells one from another. */
const png = (width: number, height: number, text = "") =>
  bytesOf([0x89], "PNG\r\n\x1a\n", u32(13), "IHDR", u32(width), u32(height), [8, 6, 0, 0, 0], u32(0), text);

const PAGE = "<!doctype html><title>Tides</title><h1>Tides</h1>";
async function makePage(ctx: AtelierAppContext, fields: Record<string, unknown> = {}): Promise<{ id: string; slug: string }> {
  return (await call(ctx, "POST", "/api/artifacts", { title: "Tides", kind: "html", content: PAGE, ...fields })).body.artifact;
}
const put = (ctx: AtelierAppContext, id: string, query: string, image = png(960, 600, query)) =>
  call(ctx, "PUT", `/api/artifacts/${id}/preview?${query}`, image);
const listed = async (ctx: AtelierAppContext, id: string) =>
  (await call(ctx, "GET", "/api/artifacts")).body.artifacts.find((a: any) => a.id === id).previews;
const render = async (ctx: AtelierAppContext, id: string, body: object = {}) =>
  (await call(ctx, "POST", `/api/artifacts/${id}/sandbox`, { theme: "light", ...body })).body;
const blobCount = (ctx: { dir: string }) => readdirSync(join(ctx.dir, "blobs")).length;

describe("library pictures", () => {
  it("stores one per theme, and shows the other theme's until there is one", async () => {
    const ctx = context();
    const { id, slug } = await makePage(ctx);
    expect(await listed(ctx, id)).toEqual([]);
    expect((await call(ctx, "GET", `/api/artifacts/${id}/preview`)).status).toBe(404);

    const light = png(960, 600, "light");
    expect((await put(ctx, slug, "theme=light", light)).body).toEqual({ saved: true });
    const [preview] = await listed(ctx, id);
    expect(preview).toMatchObject({ theme: "light", version: 1 });
    const image = await call(ctx, "GET", preview.url);
    expect(image.bytes).toEqual(light);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toContain("immutable");
    expect((await call(ctx, "GET", `/api/artifacts/${id}/preview`)).headers.get("cache-control")).toBe("no-cache");
    expect((await call(ctx, "GET", `/api/artifacts/${id}/preview?theme=dark`)).bytes).toEqual(light);

    const dark = png(960, 600, "dark");
    await put(ctx, id, "theme=dark", dark);
    expect((await call(ctx, "GET", `/api/artifacts/${id}/preview?theme=dark`)).bytes).toEqual(dark);
    expect(await listed(ctx, id)).toHaveLength(2);

    await call(ctx, "DELETE", `/api/artifacts/${id}/preview`);
    expect(await listed(ctx, id)).toEqual([]);
    expect(blobCount(ctx)).toBe(0);
  });

  it("refuses anything but a small image of a version that exists", async () => {
    const ctx = context();
    const { id } = await makePage(ctx);
    const refused = [
      await put(ctx, id, "", bytesOf("<svg onload=alert(1)>".padEnd(64))),
      await put(ctx, id, "", png(960, 600).slice(0, 20)),
      await put(ctx, id, "", png(1601, 600)),
      await put(ctx, id, "", png(960, 600, "x".repeat(1024 * 1024))),
      await put(ctx, id, "version=2"),
      await put(ctx, id, "theme=sepia"),
    ];
    expect(refused.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400]);
    expect((await put(ctx, "nobody", "")).status).toBe(404);
    expect(await listed(ctx, id)).toEqual([]);
    expect(blobCount(ctx)).toBe(0);
  });

  it("never replaces a picture with a worse one", async () => {
    const ctx = context();
    const { id } = await makePage(ctx);
    const saved = async (query: string) => (await put(ctx, id, query)).body.saved;
    expect(await saved("viewportWidth=390")).toBe(true);
    expect(await saved("viewportWidth=1280")).toBe(true);
    expect(await saved("viewportWidth=390&version=1")).toBe(false);
    expect((await put(ctx, id, "", png(480, 300))).body.saved).toBe(true);
    await call(ctx, "PATCH", `/api/artifacts/${id}`, { content: `${PAGE}<p>Two</p>` });
    expect(await saved("viewportWidth=1280&version=2")).toBe(true);
    expect(await saved("viewportWidth=1440&version=1")).toBe(false);
    expect(await listed(ctx, id)).toMatchObject([{ version: 2 }]);
    expect(blobCount(ctx)).toBe(1);

    // A dark picture of an older version is not shown over a light one of the newest.
    await put(ctx, id, "theme=dark&version=1");
    expect((await call(ctx, "GET", `/api/artifacts/${id}/preview?theme=dark`)).bytes).toEqual(png(960, 600, "viewportWidth=1280&version=2"));
  });

  it("may be a draft, which is shown until there is something better", async () => {
    const ctx = context();
    const { id } = await makePage(ctx);
    const saved = async (query: string) => (await put(ctx, id, query)).body.saved;
    const wantedOf = async (which: string) => (await render(ctx, which)).pictureOf;
    expect(await saved("draft=1")).toBe(true);
    expect(await listed(ctx, id)).toMatchObject([{ version: 1 }]);
    expect(await wantedOf(id)).toBe(1);
    const copy = (await call(ctx, "POST", `/api/artifacts/${id}/duplicate`, {})).body.artifact;
    expect(await listed(ctx, copy.id)).toHaveLength(1);
    expect(await wantedOf(copy.id)).toBe(1);

    expect(await saved("draft=1&viewportWidth=1280")).toBe(true);
    expect(await saved("viewportWidth=1280")).toBe(true);
    expect(await wantedOf(id)).toBeNull();
    expect(await saved("draft=1")).toBe(false);

    await call(ctx, "PATCH", `/api/artifacts/${id}`, { content: `${PAGE}<p>Two</p>` });
    expect(await saved("draft=1&version=1")).toBe(false);
    expect(await saved("draft=1&version=2")).toBe(true);
    expect(await wantedOf(id)).toBe(2);
    expect(await saved("version=2")).toBe(true);
    expect(await wantedOf(id)).toBeNull();
  });

  it("are asked of a page that shows the latest saved version, once", async () => {
    const ctx = context();
    const { id } = await makePage(ctx);
    const first = await render(ctx, id);
    expect(first.pictureOf).toBe(1);
    expect(first.html).toContain("picture)), false);");
    expect((await render(ctx, id, { files: { "index.html": PAGE } })).pictureOf).toBe(1);
    expect((await render(ctx, id, { files: { "index.html": `${PAGE} typing` } })).pictureOf).toBeNull();

    // Taken in a phone-sized window: a wide one is still welcome, another narrow one is not.
    await put(ctx, id, "viewportWidth=390");
    expect((await render(ctx, id)).html).toContain("picture)), true);");
    await put(ctx, id, "viewportWidth=1280");
    const again = await render(ctx, id);
    expect(again.pictureOf).toBeNull();
    expect(again.html).not.toContain("sendPicture(");
    expect((await render(ctx, id, { theme: "dark" })).pictureOf).toBe(1);

    await call(ctx, "PATCH", `/api/artifacts/${id}`, { content: `${PAGE}<p>Two</p>` });
    expect((await render(ctx, id)).pictureOf).toBe(2);
    expect((await render(ctx, id, { version: 1 })).pictureOf).toBeNull();
    const exported = await call(ctx, "GET", `/api/artifacts/${id}/export/html`);
    expect(new TextDecoder().decode(exported.bytes)).not.toContain("sendPicture(");
  });

  it("are asked for again when a file the page uses changes", async () => {
    const ctx = context();
    const { id } = await makePage(ctx, { project: "Coast", content: `${PAGE}<img src="@project/map.png">` });
    const share = (path: string, text: string) => call(ctx, "PUT", `/api/projects/coast/files/${path}`, png(10, 10, text));
    await share("map.png", "one");
    await put(ctx, id, "");
    await Bun.sleep(5);
    await share("unused.png", "x");
    expect((await render(ctx, id)).pictureOf).toBeNull();
    await share("map.png", "two");
    expect((await render(ctx, id)).pictureOf).toBe(1);
    await put(ctx, id, "");
    expect((await render(ctx, id)).pictureOf).toBeNull();
    await Bun.sleep(5);
    ctx.repo.uploadAsset(id, "logo.png", "image/png", png(8, 8));
    expect((await render(ctx, id)).pictureOf).toBe(1);
  });

  it("are never asked of a visitor", async () => {
    const ctx = context({ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s3cret-owner" });
    const login = await call(ctx, "POST", "/api/auth/login", { secret: "s3cret-owner" });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const created = await call(ctx, "POST", "/api/artifacts", { title: "Tides", kind: "html", content: PAGE, visibility: "public" }, { cookie });
    const { id, slug } = created.body.artifact;
    const url = `/api/public/artifacts/${slug}/sandbox?theme=light`;
    const visitor = (await call(ctx, "GET", url)).body;
    expect(visitor.pictureOf).toBeNull();
    expect(visitor.html).not.toContain("sendPicture(");
    expect((await call(ctx, "GET", url, undefined, { cookie })).body.pictureOf).toBe(1);
    expect((await put(ctx, id, "")).status).toBe(401);
    expect((await call(ctx, "DELETE", `/api/artifacts/${id}/preview`)).status).toBe(401);
  });

  it("go along with a duplicate, and leave nothing behind after a purge", async () => {
    const ctx = context();
    const { id } = await makePage(ctx);
    const image = png(960, 600);
    await put(ctx, id, "", image);
    const copy = (await call(ctx, "POST", `/api/artifacts/${id}/duplicate`, {})).body.artifact;
    expect(await listed(ctx, copy.id)).toMatchObject([{ theme: "light", version: 1 }]);
    expect((await render(ctx, copy.id)).pictureOf).toBeNull();
    expect(blobCount(ctx)).toBe(1);

    const purge = async (which: string) => {
      await call(ctx, "DELETE", `/api/artifacts/${which}`);
      await call(ctx, "DELETE", `/api/artifacts/${which}?permanent=1`);
    };
    await purge(id);
    expect((await call(ctx, "GET", `/api/artifacts/${copy.id}/preview`)).bytes).toEqual(image);
    await purge(copy.id);
    expect(blobCount(ctx)).toBe(0);

    // The same bytes uploaded as an asset are somebody's file.
    const third = (await makePage(ctx)).id;
    ctx.repo.uploadAsset(third, "tides.png", "image/png", image);
    await put(ctx, third, "", image);
    await call(ctx, "DELETE", `/api/artifacts/${third}/preview`);
    expect(blobCount(ctx)).toBe(1);
  });

  it("are part of a backup, and made again when the file is gone", async () => {
    const ctx = context();
    const { id } = await makePage(ctx);
    await put(ctx, id, "");
    const backups = join(ctx.dir, "backups");
    mkdirSync(backups);
    const snapshot = createSnapshot(ctx.config, backups, { kind: "manual", version: "1.0.0" })!;
    expect(snapshot.blobs).toHaveLength(1);
    const file = snapshot.blobs[0]!.sha256;
    expect(existsSync(join(backups, "blobs", file))).toBe(true);
    rmSync(join(ctx.dir, "blobs", file));
    expect((await call(ctx, "GET", `/api/artifacts/${id}/preview`)).status).toBe(404);
    expect((await render(ctx, id)).pictureOf).toBe(1);
  });

  it("are not needed for text, which has an excerpt", async () => {
    const ctx = context();
    const { id } = await makePage(ctx, { kind: "markdown", content: `# Tides\n\n${"Low water. ".repeat(1000)}` });
    const { content } = (await call(ctx, "GET", `/api/artifacts/${id}/excerpt`)).body;
    expect(content).toStartWith("# Tides");
    expect(content.length).toBeLessThanOrEqual(5000);
  });
});

describe("readImageInfo", () => {
  const riff = (chunk: string, ...rest: number[][]) => bytesOf("RIFF", u32(0), "WEBP", chunk, u32(0), ...rest, Array(8).fill(0));
  it("reads the type and size of every accepted format", () => {
    expect(readImageInfo(png(960, 600))).toEqual({ mimeType: "image/png", width: 960, height: 600 });
    const lossy = riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a], [0xc0, 0x03], [0x58, 0x02]);
    expect(readImageInfo(lossy)).toEqual({ mimeType: "image/webp", width: 960, height: 600 });
    const bits = 959 | (599 << 14);
    const lossless = riff("VP8L", [0x2f], u32(bits).reverse());
    expect(readImageInfo(lossless)).toEqual({ mimeType: "image/webp", width: 960, height: 600 });
    const extended = riff("VP8X", [0x10, 0, 0, 0], [0xbf, 0x03, 0], [0x57, 0x02, 0]);
    expect(readImageInfo(extended)).toEqual({ mimeType: "image/webp", width: 960, height: 600 });
    const segment = [0xff, 0xe0, 0, 16, ...Array(14).fill(0)];
    const jpeg = (marker: number) => bytesOf([0xff, 0xd8], segment, [0xff, marker, 0, 17, 8, 0x02, 0x58, 0x03, 0xc0], Array(10).fill(0));
    expect(readImageInfo(jpeg(0xc0))).toEqual({ mimeType: "image/jpeg", width: 960, height: 600 });
    expect(readImageInfo(jpeg(0xc2))).toEqual({ mimeType: "image/jpeg", width: 960, height: 600 });
  });
  it("gives up on anything else", () => {
    for (const bytes of [bytesOf("GIF89a".padEnd(40)), riff("ANIM"), bytesOf([0xff, 0xd8], Array(40).fill(0)), bytesOf([0xff, 0xd8], Array(40).fill(0xff)), new Uint8Array()]) {
      expect(readImageInfo(bytes)).toBeNull();
    }
  });
});
