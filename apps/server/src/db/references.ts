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

/**
 * Which of a project's shared files an artifact actually uses. Public shares expose only these.
 * Follows references through shared text files that are themselves used.
 */
export function referencedProjectPaths(
  files: Record<string, string>,
  allPaths: string[],
  sharedTexts: Record<string, string>
): Set<string> {
  const used = new Set<string>();
  const queue = Object.values(files);
  while (queue.length > 0) {
    const text = queue.pop()!;
    for (const path of allPaths) {
      if (used.has(path)) continue;
      const withoutExt = path.replace(/\.[^./]+$/, "");
      const name = path.split("/").pop()!;
      const nameWithoutExt = name.replace(/\.[^./]+$/, "");
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const isUsed =
        text.includes(`@project/${path}`) ||
        text.includes(`@project/${encoded}`) ||
        [`"`, `'`, "`"].some(
          (q) => text.includes(`@project/${withoutExt}${q}`) || text.includes(`project.url(${q}${path}${q}`)
        );
      // Relative imports only count between shared files, i.e. once a shared file is already in use.
      const isRelative =
        used.size > 0 &&
        sharedTextHas(text, sharedTexts) &&
        [`"`, `'`].some((q) => text.includes(`/${name}${q}`) || text.includes(`/${nameWithoutExt}${q}`));
      if (isUsed || isRelative) {
        used.add(path);
        const shared = sharedTexts[path];
        if (shared !== undefined) queue.push(shared);
      }
    }
  }
  return used;
}

function sharedTextHas(text: string, sharedTexts: Record<string, string>): boolean {
  for (const t of Object.values(sharedTexts)) if (t === text) return true;
  return false;
}
