import type { Context } from "hono";

/** Text of a source file, or null when the bytes are binary. */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export interface UploadedFile {
  name: string;
  mimeType?: string;
  bytes: Uint8Array;
}

/** `key=value` or `key="value"` in a header. */
function valueOf(header: string, key: string): string | undefined {
  const match = header.match(new RegExp(`[;\\s]${key}=(?:"((?:[^"\\\\]|\\\\.)*)"|([^;\\s]+))`, "i"));
  return match?.[1]?.replace(/\\"/g, '"') ?? match?.[2];
}

/** The parts of a multipart form. `formData()` won't do: in Bun 1.2 a file that starts with a zero byte, as most videos do, arrives empty. */
export async function readForm(c: Context): Promise<{ fields: Record<string, string>; files: UploadedFile[] }> {
  const body = Buffer.from(await c.req.arrayBuffer());
  const line = `\r\n--${valueOf(c.req.header("content-type") ?? "", "boundary")}`;
  const fields: Record<string, string> = {};
  const files: UploadedFile[] = [];
  // Before the first one there may be no line break.
  let start = body.indexOf(line.slice(2)) + line.length - 2;
  for (let end; (end = body.indexOf(line, start)) !== -1; start = end + line.length) {
    const split = body.indexOf("\r\n\r\n", start);
    const about = body.toString("utf8", start, split);
    const bytes = body.subarray(split + 4, end);
    const disposition = about.match(/^content-disposition:.*$/im)?.[0] ?? "";
    // What Python sends for a name with accents.
    const encoded = valueOf(disposition, "filename\\*")?.match(/^utf-8''(.+)$/i)?.[1];
    const name = encoded ? decodeURIComponent(encoded) : valueOf(disposition, "filename");
    const field = valueOf(disposition, "name") ?? "";
    if (name === undefined) fields[field] = bytes.toString("utf8");
    else if (field === "file" && (name || bytes.byteLength > 0)) files.push({ name, mimeType: about.match(/^content-type:\s*(\S+)/im)?.[1], bytes });
  }
  return { fields, files };
}
