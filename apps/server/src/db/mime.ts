const UNKNOWN = "application/octet-stream";

/**
 * Goes by the name if it can. What a browser or a program says depends on the computer it runs on: with Excel installed,
 * a CSV file is `application/vnd.ms-excel`.
 */
export function inferMimeFromFilename(filename: string, provided?: string): string {
  const known = Bun.file(filename).type.split(";")[0]!;
  return known !== UNKNOWN ? known : (provided?.match(/^\s*([\w.+-]+\/[\w.+-]+)/)?.[1]!.toLowerCase() ?? UNKNOWN);
}

/** For a file that is text. Browsers would download most of the types for programs, such as `application/toml`. */
export function textType(filename: string): string {
  const type = inferMimeFromFilename(filename, "text/plain");
  // Officially `.rs` is some kind of XML.
  const isKnown = !type.startsWith("application/") || (/[/+](json|xml)$/.test(type) && !/\.rs$/i.test(filename));
  return isKnown ? type : "text/plain";
}
