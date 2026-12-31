import { unzipSync } from "fflate";

/** Whole-folder uploads: `zip -qr - . | curl --data-binary @- -H "content-type: application/zip"`. */
const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|\._)/;

export function readZip(bytes: Uint8Array): Array<{ path: string; bytes: Uint8Array }> {
  let entries = 0;
  let total = 0;
  const files = unzipSync(bytes, {
    filter(file) {
      if (file.name.endsWith("/") || JUNK.test(file.name)) return false;
      entries++;
      total += file.originalSize;
      if (entries > MAX_ZIP_ENTRIES) throw new Error(`Zip has more than ${MAX_ZIP_ENTRIES} files`);
      if (total > MAX_ZIP_BYTES) throw new Error("Zip unpacks to more than 200 MB");
      return true;
    },
  });
  return Object.entries(files).map(([path, content]) => ({ path, bytes: content }));
}

/** Text of a source file, or null when the bytes are binary. */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * A stored file exactly as saved. Never rendered: these URLs share the studio's origin, so an
 * uploaded page opened from here must not run with the owner's session.
 */
export function rawFileResponse(path: string, mimeType: string, content: Uint8Array | string): Response {
  const isText = typeof content === "string";
  return new Response(isText ? content : new Blob([content as BlobPart]), {
    headers: {
      "content-type": isText ? "text/plain; charset=utf-8" : mimeType,
      "content-disposition": `attachment; filename="${path.split("/").pop()!.replace(/[^\w. -]/g, "_")}"`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
}
