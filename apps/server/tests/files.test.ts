import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { textType } from "../src/db/mime.js";
import { readZip, writeZip } from "../src/zip.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const HELLO = bytes("hello hello hello hello hello");
const FILES = { "Größe.txt": HELLO, "b.bin": new Uint8Array([0, 1, 2]) };

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function context(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "atelier-files-"));
  const ctx = createAtelierApp(loadConfig({ ATELIER_MODE: "local", ATELIER_DATA_DIR: dir, ATELIER_PUBLIC_URL: "http://atelier.test", ...env }));
  cleanups.push(() => {
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return ctx;
}

describe("zip files", () => {
  const read = async (zip: Uint8Array) =>
    Object.fromEntries(await Promise.all(readZip(zip).map(async ({ path, bytes }) => [path, new Uint8Array(await bytes())] as const)));

  // `FILES`, each time by another program.
  const FROM = {
    // It doesn't know the sizes in advance, and doesn't say that names are UTF-8.
    "`zip` on a Mac":
      "UEsDBBQACAAIANamn10AAAAAAAAAAB0AAAALAAAAR3LDtsOfZS50eHTLSM3JyVfIwE4CAFBLBwj20lM4CwAAAB0AAABQSwMEFAAIAAgA1qafXQAAAAAAAAAAAwAAAAUAAABiLmJpbmNgZAIAUEsHCH+JVAgFAAAAAwAAAFBLAQIeAxQACAAIANamn1320lM4CwAAAB0AAAALAAAAAAAAAAEAAACkgQAAAABHcsO2w59lLnR4dFBLAQIeAxQACAAIANamn11/iVQIBQAAAAMAAAAFAAAAAAAAAAAAAACkgUQAAABiLmJpblBLBQYAAAAAAgACAGwAAAB8AAAAAAA=",
    "Windows, with names of its own":
      "UEsDBBQAAAAAANamn1320lM4HQAAAB0AAAAJAAAAR3KU4WUudHh0aGVsbG8gaGVsbG8gaGVsbG8gaGVsbG8gaGVsbG9QSwMEFAAAAAAA1qafXX+JVAgDAAAAAwAAAAUAAABiLmJpbgABAlBLAQIUAxQAAAAAANamn1320lM4HQAAAB0AAAAJAAAAAAAAAAAAAACAAQAAAABHcpThZS50eHRQSwECFAMUAAAAAADWpp9df4lUCAMAAAADAAAABQAAAAAAAAAAAAAAgAFEAAAAYi5iaW5QSwUGAAAAAAIAAgBqAAAAagAAAAAA",
    "Python, ready for more than 4 GB": "UEsDBC0AAAgAAAAAIQD20lM4//////////8LABQAR3LDtsOfZS50eHQBABAAHQAAAAAAAAAdAAAAAAAAAGhlbGxvIGhlbGxvIGhlbGxvIGhlbGxvIGhlbGxvUEsDBC0AAAAAAAAAIQB/iVQI//////////8FABQAYi5iaW4BABAAAwAAAAAAAAADAAAAAAAAAAABAlBLAQItAy0AAAgAAAAAIQD20lM4//////////8LABQAAAAAAAAAAACAAQAAAABHcsO2w59lLnR4dAEAEAAdAAAAAAAAAB0AAAAAAAAAUEsBAi0DLQAAAAAAAAAhAH+JVAj//////////wUAHAAAAAAAAAAAAIAB/////2IuYmluAQAYAAMAAAAAAAAAAwAAAAAAAABaAAAAAAAAAFBLBgYsAAAAAAAAAC0ALQAAAAAAAAAAAAIAAAAAAAAAAgAAAAAAAACcAAAAAAAAAJQAAAAAAAAAUEsGBwAAAAAwAQAAAAAAAAEAAABQSwUGAAAAAAIAAgCcAAAAlAAAAAAA",
  };
  for (const [program, zip] of Object.entries(FROM)) {
    it(`reads one from ${program}`, async () => expect(await read(Buffer.from(zip, "base64"))).toEqual(FILES));
  }

  it("writes what others can read", async () => {
    const files = { ...FILES, "empty.txt": new Uint8Array(), "in/日本語 😀.bin": crypto.getRandomValues(new Uint8Array(5000)) };
    const zip = await writeZip(files);
    expect(unzipSync(zip)).toEqual(files);
    expect(await read(zip)).toEqual(files);
  });

  it("leaves out what computers put into folders for themselves", async () => {
    const zip = await writeZip({ "a.txt": HELLO, ".DS_Store": HELLO, "in/Thumbs.db": HELLO, "__MACOSX/._a.txt": HELLO, "in/._b": HELLO });
    expect(readZip(zip).map(({ path }) => path)).toEqual(["a.txt"]);
  });

  it("says why it can't read one", async () => {
    const good = Buffer.from(await writeZip(FILES));
    const inList = good.lastIndexOf("Größe.txt") - 46;
    const changed = (change: (zip: Buffer) => void) => {
      const zip = Buffer.from(good);
      change(zip);
      return read(zip);
    };
    await expect(changed((zip) => zip.writeUInt16LE(1, inList + 8))).rejects.toThrow("Encrypted");
    await expect(changed((zip) => zip.writeUInt16LE(12, inList + 10))).rejects.toThrow("Unsupported zip compression method");
    await expect(changed((zip) => zip.writeUInt32LE(300e6, inList + 24))).rejects.toThrow("more than 200 MB");
    // It says that the file is smaller than it is.
    await expect(changed((zip) => zip.writeUInt32LE(5, inList + 24))).rejects.toThrow("damaged");
    await expect(changed((zip) => (zip[zip.indexOf("b.bin") + 5]! ^= 1))).rejects.toThrow("damaged");
    await expect(read(good.subarray(0, 60))).rejects.toThrow("incomplete");
    await expect(read(bytes("hello"))).rejects.toThrow("incomplete");
    const many = await writeZip(Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`${i}.txt`, HELLO])));
    await expect(read(many)).rejects.toThrow("more than 2000 files");
  });
});

describe("stored files", () => {
  /** Over a real connection: what a program gets isn't always what the app has answered. */
  async function serve(env?: Record<string, string>) {
    const ctx = context(env);
    const server = Bun.serve({ port: 0, fetch: ctx.app.fetch, maxRequestBodySize: Number.MAX_SAFE_INTEGER });
    cleanups.push(() => void server.stop(true));
    const { artifact } = await post(`${server.url}api/artifacts`, { title: "Page", kind: "html", content: "<p>Hi" });
    return { ctx, url: String(server.url), artifact };
  }
  const post = async (url: string, body: object) =>
    (await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as any;

  it("sends the part of a file that is asked for", async () => {
    const { url, artifact } = await serve();
    const content = crypto.getRandomValues(new Uint8Array(100_000));
    const upload = { filename: "clip.mp4", base64: Buffer.from(content).toString("base64") };
    const { asset } = await post(`${url}api/artifacts/${artifact.id}/assets`, upload);
    await fetch(`${url}api/projects/clips/files/clip.mp4`, { method: "PUT", body: content });
    for (const file of [url + asset.url.slice(1), `${url}api/projects/clips/files/clip.mp4`]) {
      const get = async (headers: Record<string, string>, method = "GET") => {
        const res = await fetch(file, { method, headers });
        return { res, status: res.status, part: res.headers.get("content-range"), body: new Uint8Array(await res.arrayBuffer()) };
      };
      const whole = await get({});
      expect(whole).toMatchObject({ status: 200, part: null, body: content });
      expect(whole.res.headers.get("accept-ranges")).toBe("bytes");
      const etag = whole.res.headers.get("etag")!;
      expect(await get({ range: "bytes=5-9" })).toMatchObject({ status: 206, part: "bytes 5-9/100000", body: content.slice(5, 10) });
      expect(await get({ range: "bytes=99990-" })).toMatchObject({ status: 206, body: content.slice(-10) });
      expect(await get({ range: "bytes=-3", "if-range": etag })).toMatchObject({ status: 206, body: content.slice(-3) });
      expect(await get({ range: "bytes=99990-200000" })).toMatchObject({ status: 206, part: "bytes 99990-99999/100000" });
      expect(await get({ range: "bytes=100000-" })).toMatchObject({ status: 416, part: "bytes */100000" });
      // All of it: another file by now, or several parts at once.
      expect(await get({ range: "bytes=5-9", "if-range": '"other"' })).toMatchObject({ status: 200, body: content });
      expect(await get({ range: "bytes=5-9,20-30" })).toMatchObject({ status: 200, body: content });
      expect(await get({ "if-none-match": etag })).toMatchObject({ status: 304, body: new Uint8Array() });
      const head = await get({}, "HEAD");
      expect(head).toMatchObject({ status: 200, body: new Uint8Array() });
      expect(head.res.headers.get("content-length")).toBe("100000");
    }
  });

  it("streams long ranges instead of reading them into memory", async () => {
    const { url } = await serve();
    const content = new Uint8Array(3_000_001).map((_, i) => (i * 31) ^ (i >> 8));
    await fetch(`${url}api/projects/clips/files/clip.mp4`, { method: "PUT", body: content });
    const sizes: number[] = [];
    const read = Blob.prototype.arrayBuffer;
    const reads = spyOn(Blob.prototype, "arrayBuffer").mockImplementation(async function (this: Blob) {
      const buffer = await read.call(this);
      sizes.push(buffer.byteLength);
      return buffer;
    });
    cleanups.push(() => reads.mockRestore());
    const chunk = 256 * 1024;
    for (const [from, to] of [[0, content.length], [7, content.length], [0, chunk], [0, chunk + 1], [chunk - 1, 2 * chunk + 1]] as const) {
      const res = await fetch(`${url}api/projects/clips/files/clip.mp4`, { headers: { range: `bytes=${from}-${to === content.length ? "" : to - 1}` } });
      expect([res.status, res.headers.get("content-range")]).toEqual([206, `bytes ${from}-${to - 1}/${content.length}`]);
      expect(Buffer.from(await res.arrayBuffer()).equals(content.subarray(from, to))).toBe(true);
    }
    expect(Math.max(0, ...sizes)).toBeLessThanOrEqual(chunk);
  });

  it("marks the ETag of a compressed response as weak, without adding a second W/", async () => {
    const { app, repo } = context();
    const json = JSON.stringify(Array(2000).fill("word"));
    app.post("/api/weak", () => new Response(json, { headers: { "content-type": "application/json", etag: 'W/"1"' } }));
    await app.request("/api/projects/p/files/data.json", { method: "PUT", body: json });
    const { sha256 } = repo.projects.listFiles("p")[0]!;
    const etagOf = async (path: string, method: string, encoding: string) => {
      const res = await app.request(path, { method, headers: { "accept-encoding": encoding } });
      expect(res.headers.get("content-encoding")).toBe(encoding || null);
      return res.headers.get("etag");
    };
    expect(await etagOf("/api/projects/p/files/data.json", "GET", "")).toBe(`"${sha256}"`);
    expect(await etagOf("/api/projects/p/files/data.json", "GET", "gzip")).toBe(`W/"${sha256}"`);
    expect(await etagOf("/api/weak", "POST", "gzip")).toBe('W/"1"');
  });

  it("lets browsers cache private files only in local mode", async () => {
    const production = { ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s" };
    const cached = (who: string) => `${who}, max-age=31536000, immutable`;
    for (const [env, kept] of [[{}, cached("private")], [production, "private, no-store"]] as const) {
      const { app, repo } = context(env);
      const urlOf = (visibility: "private" | "unlisted" | "public") => {
        const { id } = repo.createArtifact({ title: visibility, kind: "html", content: "<p>", visibility, authorType: "agent", authorLabel: "Agent", tags: [] });
        return repo.uploadAsset(id, "a.png", "image/png", HELLO)!.url;
      };
      repo.projects.create({ name: "Shared" });
      const urls = [urlOf("private"), repo.projects.putFile("shared", "a.png", HELLO, "Agent").url, urlOf("unlisted"), urlOf("public")];
      const answers = await Promise.all(urls.map(async (url) => (await app.request(url)).headers.get("cache-control")));
      expect(answers).toEqual([kept, kept, cached("public"), cached("public")]);
    }
  });

  it("lets pages read parts of them, although they come from nowhere", async () => {
    const { url, artifact } = await serve();
    const { asset } = await post(`${url}api/artifacts/${artifact.id}/assets`, { filename: "map.pmtiles", base64: "AAEC" });
    const headers = { origin: "null", "access-control-request-method": "GET", "access-control-request-headers": "range" };
    const asked = await fetch(url + asset.url.slice(1), { method: "OPTIONS", headers });
    expect(asked.headers.get("access-control-allow-headers")?.toLowerCase()).toBe("range");
    const got = await fetch(url + asset.url.slice(1), { headers: { origin: "null", range: "bytes=1-1" } });
    expect(got.status).toBe(206);
    expect(got.headers.get("access-control-allow-origin")).toBe("*");
    expect(got.headers.get("access-control-expose-headers")).toContain("Content-Range");
    expect(got.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });

  it("takes files in a form however they start, and gives them back under their names", async () => {
    const { url, artifact } = await serve();
    const video = new Uint8Array([0, 0, 0, 24, 1, 13, 10, 13, 10, 45, 45]);
    const parts = [
      `Content-Disposition: form-data; name="authorLabel"\r\n\r\nAmélie`,
      `Content-Disposition: form-data; name="file"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n${Buffer.from(video).toString("latin1")}`,
      // As Python does it.
      `Content-Disposition: form-data; name="file"; filename*=UTF-8''Gr%C3%B6%C3%9Fe%20(1).pdf\r\n\r\n%PDF`,
      `Content-Disposition: form-data; name=file; filename=plain.txt\r\n\r\nplain`,
      // A field for a file that nobody has chosen.
      `Content-Disposition: form-data; name="file"; filename=""\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ];
    const form = Buffer.concat([
      ...parts.map((part, i) => Buffer.from(`--Xy z\r\n${part}\r\n`, i === 1 ? "latin1" : "utf8")),
      Buffer.from("--Xy z--\r\n"),
    ]);
    const headers = { "content-type": `multipart/form-data; boundary="Xy z"` };
    const { files } = (await (await fetch(`${url}api/projects/forms/files`, { method: "POST", headers, body: form })).json()) as any;
    expect(files.map((file: any) => [file.path, file.mimeType, file.byteSize, file.authorLabel])).toEqual([
      ["clip.mp4", "video/mp4", 11, "Amélie"],
      ["Größe (1).pdf", "application/pdf", 4, "Amélie"],
      ["plain.txt", "text/plain", 5, "Amélie"],
    ]);
    const clip = await fetch(`${url}api/projects/forms/files/clip.mp4`);
    expect(new Uint8Array(await clip.arrayBuffer())).toEqual(video);

    const { assets } = (await (await fetch(`${url}api/artifacts/${artifact.id}/assets`, { method: "POST", headers, body: form })).json()) as any;
    const pdf = await fetch(url + assets[1].url.slice(1));
    expect(pdf.headers.get("content-disposition")).toBe(
      `attachment; filename="Gr__e _1_.pdf"; filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%281%29.pdf`
    );
  });

  it("rejects malformed multipart forms, and accepts a `filename*` with invalid encoding", async () => {
    const { app, repo } = context();
    const { slug } = repo.createArtifact({ title: "A", kind: "html", content: "<p>", visibility: "private", authorType: "agent", authorLabel: "Agent", tags: [] });
    const part = (name: string) => `Content-Disposition: form-data; name="file"; ${name}\r\n\r\ntext\r\n`;
    const send = async (path: string, type: string, body: string) => {
      const res = await app.request(path, { method: "POST", headers: { "content-type": type }, body });
      return { status: res.status, body: (await res.json()) as any };
    };
    const form = "multipart/form-data; boundary=X";
    const cases = [
      ["multipart/form-data", `--X\r\n${part('filename="a.txt"')}--X--\r\n`, "the Content-Type header has no boundary"],
      ["multipart/form-data", `--undefined\r\n${part('filename="a.txt"')}--undefined--\r\n`, "the Content-Type header has no boundary"],
      [form, "", "the body does not contain the boundary"],
      [form, `--Y\r\n${part('filename="a.txt"')}--Y--\r\n`, "the body does not contain the boundary"],
      [form, `--X\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n--X--\r\n`, "a part has no blank line after its headers"],
      [form, `--X\r\nContent-Disposition: form-data; name="title"\r\n--X\r\n${part('filename="a.txt"')}--X--\r\n`, "a part has no blank line after its headers"],
    ] as const;
    for (const path of ["/api/projects/p/files", "/api/artifacts", `/api/artifacts/${slug}/assets`]) {
      for (const [type, body, message] of cases) {
        expect(await send(path, type, body)).toMatchObject({ status: 400, body: { error: `Malformed multipart form: ${message}` } });
      }
    }
    expect(repo.listArtifacts({})).toHaveLength(1);

    const names = [`filename*=UTF-8''100%.txt`, `filename="half.txt"; filename*=UTF-8''50%.txt`, `filename="other.txt"; filename*=UTF-8''caf%C3%A9.txt`];
    const { files } = (await send("/api/projects/p/files", form, `--X\r\n${names.map(part).join("--X\r\n")}--X--\r\n`)).body;
    expect(files.map((file: { path: string }) => file.path)).toEqual(["100%.txt", "half.txt", "café.txt"]);
  });

  it("says what is too large, also when a request doesn't say how long it is", async () => {
    const { url } = await serve({ ATELIER_MAX_ASSET_BYTES: "1000" });
    expect(((await (await fetch(`${url}api/auth/session`)).json()) as any).maxFileBytes).toBe(1000);
    const large = await fetch(`${url}api/projects/p/files/large.bin`, { method: "PUT", body: new Uint8Array(1001) });
    expect(large.status).toBe(400);
    expect(await large.text()).toContain("File too large (1001 B). Maximum file size is 1000 B.");

    const mb = new Uint8Array(1024 * 1024);
    const stream = (length: number) =>
      new ReadableStream({
        pull(controller) {
          if (length-- > 0) controller.enqueue(mb);
          else controller.close();
        },
      });
    const { app } = context();
    const put = (body: BodyInit, headers = {}) => app.request("/api/projects/p/files/a.bin", { method: "PUT", body, headers });
    for (const refused of [await put(stream(80)), await put("", { "content-length": String(80 * mb.length) })]) {
      expect(refused.status).toBe(413);
      expect(((await refused.json()) as any).error).toContain("Maximum request size is 70 MB; maximum file size is 50 MB.");
    }
    const some = await put(stream(3));
    expect(((await some.json()) as any).file.byteSize).toBe(3 * mb.length);
  });

  it("finds a file whatever way an accent in its name is put together", async () => {
    const { app, repo } = context();
    const [composed, decomposed] = ["Größe.txt".normalize("NFC"), "Größe.txt".normalize("NFD")];
    expect(composed).not.toBe(decomposed);
    const send = (path: string, name: string) => app.request(`${path}/${encodeURIComponent(name)}`, { method: "PUT", body: "one" });
    await send("/api/projects/p/files", decomposed);
    await send("/api/projects/p/files", composed);
    expect(repo.projects.listFiles("p")).toHaveLength(1);
    const { slug } = repo.createArtifact({ title: "A", kind: "html", content: "<p>", visibility: "private", authorType: "agent", authorLabel: "Agent", tags: [] });
    await send(`/api/artifacts/${slug}/files`, decomposed);
    for (const path of ["/api/projects/p/files", `/api/artifacts/${slug}/files`]) {
      for (const name of [composed, decomposed]) {
        expect(await (await app.request(`${path}/${encodeURIComponent(name)}`)).text()).toBe("one");
      }
    }
  });
});

it("shows text files as what browsers know", () => {
  const types = ["a.json", "a.kml", "a.svg", "a.css", "a.csv", "a.toml", "a.rs", "a.sh", "a.mmd", "a.prisma"].map(textType);
  expect(types).toEqual([
    ...["application/json", "application/vnd.google-earth.kml+xml", "image/svg+xml", "text/css", "text/csv"],
    ...["text/plain", "text/plain", "text/plain", "text/plain", "text/plain"],
  ]);
});
