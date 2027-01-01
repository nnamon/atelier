import type { Context } from "hono";
import type { StoredFile } from "../db/blobs.js";

/** Browsers show these by themselves. Anything else is saved, so that no upload ever runs at the studio's own address. */
const SHOWN = /^(image\/(?!svg)|audio\/|video\/|font\/|model\/)/;

/** Makes a browser save the answer under a name. The first is for programs that don't know the second. */
function savedAs(name: string): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${name.replace(/[^\w. -]/g, "_")}"; filename*=UTF-8''${encoded}`;
}

/** What `bytes=0-99`, `bytes=100-` or `bytes=-100` asks for, from the first byte up to the one after the last. */
function rangeOf(header: string | undefined, size: number): [number, number] | null {
  const [, first, last] = header?.match(/^bytes=(\d*)-(\d*)$/) ?? [];
  if (first) return [Number(first), last ? Math.min(Number(last) + 1, size) : size];
  return last ? [Math.max(0, size - Number(last)), size] : null;
}

/** Bun 1.2 sends the whole file if the response body is a slice of it. */
const SENDS_SLICES = Bun.semver.satisfies(Bun.version, ">=1.5.0");
const CHUNK_BYTES = 256 * 1024;

/** Streams the bytes of a file from `start` up to `end` in chunks. */
function streamPart(path: string, start: number, end: number): ReadableStream<Uint8Array> {
  let at = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = Math.min(at + CHUNK_BYTES, end);
        controller.enqueue(new Uint8Array(await Bun.file(path).slice(at, next).arrayBuffer()));
        at = next;
        if (at === end) controller.close();
      },
    },
    { highWaterMark: 0 }
  );
}

const headersOf = (name: string, mimeType: string, isShown: boolean): Record<string, string> => ({
  "content-type": mimeType,
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
  ...(isShown ? {} : { "content-disposition": savedAs(name) }),
});

/** A source file as it is. Never rendered: it is at the studio's own address, where a page would have the owner's session. */
export const serveText = (path: string, text: string): Response =>
  new Response(text, {
    headers: { ...headersOf(path.split("/").pop()!, "text/plain; charset=utf-8", false), "cache-control": "private, no-store" },
  });

/** A stored file, or the part that is asked for. Without parts, browsers can't jump to a place in a video. */
export function serveFile(c: Context, file: StoredFile, cacheControl: string, isShown = SHOWN.test(file.mimeType)) {
  const stored = Bun.file(file.location);
  const etag = `"${file.sha256}"`;
  const headers = { ...headersOf(file.name, file.mimeType, isShown), "cache-control": cacheControl, "accept-ranges": "bytes", etag };
  if (c.req.header("if-none-match")?.includes(etag)) return new Response(null, { status: 304, headers });

  const { size } = stored;
  const range = (c.req.header("if-range") ?? etag) === etag ? rangeOf(c.req.header("range"), size) : null;
  if (!range) return new Response(stored, { headers: { ...headers, "content-length": String(size) } });
  const [start, end] = range;
  if (start >= end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  return new Response(SENDS_SLICES ? stored.slice(start, end) : streamPart(file.location, start, end), {
    status: 206,
    headers: { ...headers, "content-range": `bytes ${start}-${end - 1}/${size}`, "content-length": String(end - start) },
  });
}
