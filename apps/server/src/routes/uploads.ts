import { extname } from "node:path";
import { unzipSync } from "fflate";
import type { ArtifactKind } from "@atelier/shared";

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

const KIND_BY_EXT: Record<string, ArtifactKind> = {
  ".html": "html",
  ".htm": "html",
  ".md": "markdown",
  ".mdx": "markdown",
  ".tsx": "react",
  ".jsx": "react",
  ".svg": "svg",
  ".mmd": "mermaid",
};
const ENTRY_NAMES = ["index.html", "App.tsx", "App.jsx", "Scene.tsx", "slides.md", "index.md", "README.md"];

/** Picks what to open first, and the kind that goes with it, from the names of uploaded files. */
export function inferEntry(paths: string[], kind?: ArtifactKind): { entryFile: string; kind: ArtifactKind } | null {
  const fits = (path: string) => {
    const natural = KIND_BY_EXT[extname(path).toLowerCase()];
    if (!natural) return false;
    if (!kind || kind === natural) return true;
    return (kind === "deck" && natural !== "svg" && natural !== "mermaid" && natural !== "html") || (kind === "3d" && natural === "react");
  };
  const entryFile = ENTRY_NAMES.find((n) => paths.includes(n) && fits(n)) ?? paths.find(fits) ?? (kind ? paths[0] : undefined);
  if (!entryFile) return null;
  return { entryFile, kind: kind ?? KIND_BY_EXT[extname(entryFile).toLowerCase()]! };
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
