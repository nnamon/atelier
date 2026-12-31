/** Text scanning helpers shared by search indexing, backlinks, and project-file scoping. */

const WIKI_LINK = /\[\[([a-z0-9][a-z0-9-]{1,62})(?:#[^\]|]*)?(?:\|[^\]\n]*)?\]\]/gi;
const STUDIO_LINK = /\/a\/([a-z0-9][a-z0-9-]{1,62})/gi;
const MAX_INDEXED_CHARS = 400_000;

/** Slugs of other artifacts referenced as `[[slug]]` or `/a/slug`. */
export function extractArtifactLinks(files: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const content of Object.values(files)) {
    for (const re of [WIKI_LINK, STUDIO_LINK]) {
      for (const m of content.matchAll(re)) out.add(m[1]!.toLowerCase());
    }
  }
  return [...out];
}

/** Human-meaningful text of an artifact: drops embedded data URIs, and markup noise from HTML/SVG. */
export function searchableText(files: Record<string, string>): string {
  const parts: string[] = [];
  let budget = MAX_INDEXED_CHARS;
  for (const [path, raw] of Object.entries(files)) {
    if (budget <= 0) break;
    if (/\.css$/i.test(path)) continue;
    let text = raw.replace(/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g, " ");
    if (/\.(html?|svg)$/i.test(path)) {
      text = text
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
    }
    text = text.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").slice(0, budget);
    budget -= text.length;
    parts.push(text);
  }
  return parts.join("\n");
}

function* placesAfter(text: string, words: string): Generator<number> {
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) yield at + words.length;
}

const isQuote = (char: string | undefined) => char === `"` || char === `'` || char === "`";
/** Whether a file name can end at `at`. Another file may have a longer one that starts the same. */
const isNameEnd = (text: string, at: number) => !/^(?:[\w-]|\.\w)/.test(text.slice(at, at + 2));

/**
 * Which of a project's shared files an artifact actually uses. Public shares expose only these.
 * Follows references through shared text files that are themselves used. Those can hold many megabytes of data, so each
 * is read through once, however many files there are to look for.
 */
export function referencedProjectPaths(
  files: Record<string, string>,
  allPaths: string[],
  sharedTexts: Record<string, string>
): Set<string> {
  const shared = allPaths.map((path) => {
    const name = path.split("/").pop()!;
    const withoutExt = (p: string) => p.replace(/\.[^./]+$/, "");
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    return { path, encoded, stem: withoutExt(path), names: [name, withoutExt(name)] };
  });
  const byName = new Map<string, string[]>();
  for (const { path, names } of shared) for (const name of names) byName.set(name, [...(byName.get(name) ?? []), path]);

  const used = new Set<string>();
  const queue = Object.values(files).map((text) => ({ text, isShared: false }));
  const use = (path: string) => {
    if (used.has(path)) return;
    used.add(path);
    if (sharedTexts[path] !== undefined) queue.push({ text: sharedTexts[path], isShared: true });
  };

  while (queue.length > 0) {
    const { text, isShared } = queue.pop()!;
    for (const at of placesAfter(text, "@project/")) {
      for (const { path, encoded, stem } of shared) {
        const isNamed = [path, encoded].some((name) => text.startsWith(name, at) && isNameEnd(text, at + name.length));
        if (isNamed || (text.startsWith(stem, at) && isQuote(text[at + stem.length]))) use(path);
      }
    }
    for (const at of placesAfter(text, "project.url(")) {
      if (!isQuote(text[at])) continue;
      for (const { path } of shared) if (text.startsWith(path + text[at], at + 1)) use(path);
    }
    // Relative imports only count between shared files.
    if (!isShared) continue;
    for (const [, name] of text.matchAll(/\/([^/"'\n]+)["']/g)) byName.get(name!)?.forEach(use);
  }
  return used;
}
