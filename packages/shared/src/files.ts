/** Whether an address is that of another site, or of a place in the page itself. */
export const leadsElsewhere = (address: string): boolean => /^(?:[a-z][a-z0-9+.-]*:|\/\/|[#?]|$)/i.test(address.trim());

/** A file name as it is, from how an address writes it. */
export function decodeName(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A literal % in the name.
    return text;
  }
}

export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * Which of `files` a page or document means by an address it contains: `logo.svg`, `./js/app.js`, `/data.json?v=2` or
 * `@project/logo.png`. `folder` is where the text with the address is, such as `css/`.
 *
 * Files sent one by one have lost their folders. If nothing is at `img/logo.png`, a `logo.png` is what is meant.
 */
export function findFile(address: string, files: Record<string, unknown>, folder = ""): string | undefined {
  if (leadsElsewhere(address)) return undefined;
  const text = address.trim();
  const base = text.startsWith("@project/") ? "" : folder.split("/").map(encodeURIComponent).join("/");
  const path = decodeName(new URL(text, `http://artifact/${base}`).pathname.slice(1));
  const names = path.startsWith("@project/")
    ? [path]
    : [path, path.replace(/^assets\//, ""), path.replace(/\//g, "_"), path.replace(/^.*\//, "")];
  return names.find((name) => Object.hasOwn(files, name));
}
