import type { Context } from "hono";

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

/** The file name in a `Content-Disposition`. Python sends `filename*=utf-8''caf%C3%A9.png` for a name with accents. */
function filenameOf(disposition: string): string | undefined {
  const plain = valueOf(disposition, "filename");
  const encoded = valueOf(disposition, "filename\\*")?.match(/^utf-8''(.+)$/i)?.[1];
  try {
    return encoded ? decodeURIComponent(encoded) : plain;
  } catch {
    return plain ?? encoded;
  }
}

const malformed = (why: string) => new Error(`Malformed multipart form: ${why}`);

/** The parts of a multipart form. `formData()` won't do: in Bun 1.2 a file that starts with a zero byte, as most videos do, arrives empty. */
export async function readForm(c: Context): Promise<{ fields: Record<string, string>; files: UploadedFile[] }> {
  const boundary = valueOf(c.req.header("content-type") ?? "", "boundary");
  if (!boundary) throw malformed("the Content-Type header has no boundary");
  const body = Buffer.from(await c.req.arrayBuffer());
  const line = `\r\n--${boundary}`;
  const fields: Record<string, string> = {};
  const files: UploadedFile[] = [];
  // Before the first one there may be no line break.
  const first = body.indexOf(line.slice(2));
  if (first === -1) throw malformed("the body does not contain the boundary");
  let start = first + line.length - 2;
  for (let end; (end = body.indexOf(line, start)) !== -1; start = end + line.length) {
    const split = body.indexOf("\r\n\r\n", start);
    if (split === -1 || split > end) throw malformed("a part has no blank line after its headers");
    const about = body.toString("utf8", start, split);
    const bytes = body.subarray(split + 4, end);
    const disposition = about.match(/^content-disposition:.*$/im)?.[0] ?? "";
    const name = filenameOf(disposition);
    const field = valueOf(disposition, "name") ?? "";
    if (name === undefined) fields[field] = bytes.toString("utf8");
    else if (field === "file" && (name || bytes.byteLength > 0)) files.push({ name, mimeType: about.match(/^content-type:\s*(\S+)/im)?.[1], bytes });
  }
  return { fields, files };
}
