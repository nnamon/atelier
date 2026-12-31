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
export async function serveFile(c: Context, file: StoredFile, cacheControl: string, isShown = SHOWN.test(file.mimeType)) {
  const stored = Bun.file(file.location);
  const etag = `"${file.sha256}"`;
  const headers = { ...headersOf(file.name, file.mimeType, isShown), "cache-control": cacheControl, "accept-ranges": "bytes", etag };
  if (c.req.header("if-none-match")?.includes(etag)) return new Response(null, { status: 304, headers });

  const { size } = stored;
  const range = (c.req.header("if-range") ?? etag) === etag ? rangeOf(c.req.header("range"), size) : null;
  if (!range) return new Response(stored, { headers: { ...headers, "content-length": String(size) } });
  const [start, end] = range;
  if (start >= end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  // Not as a slice of the file: Bun 1.2 sends all of it.
  return new Response(await stored.slice(start, end).arrayBuffer(), {
    status: 206,
    headers: { ...headers, "content-range": `bytes ${start}-${end - 1}/${size}`, "content-length": String(end - start) },
  });
}
