/** Finds what the files of an artifact refer to. */
import { decodeName, looseName } from "@atelier/shared";
import { withoutReferences } from "./search.js";

const WIKI_LINK = /\[\[([a-z0-9][a-z0-9-]{1,62})(?:#[^[\]|\n]*)?(?:\|[^[\]\n]*)?\]\]/gi;
const STUDIO_LINK = /\/a\/([a-z0-9][a-z0-9-]{1,62})/gi;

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

function* placesAfter(text: string, words: string): Generator<number> {
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) yield at + words.length;
}

const isQuote = (char: string | undefined) => char === `"` || char === `'` || char === "`";
/** Whether a file name can end at `at`. Another file may have a longer one that starts the same. */
const isNameEnd = (text: string, at: number) => !/^(?:[\w-]|\.\w)/.test(text.slice(at, at + 2));
/** Without what addresses and HTML have in place of some characters. */
const decoded = (text: string) => withoutReferences(text.replace(/(?:%[\da-f]{2})+/gi, decodeName));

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
  // Whatever finds a file when it is wanted has to find it here too, or it is missing only for visitors.
  type Names = Map<string, string[]>;
  const [byPath, byStem, byName]: [Names, Names, Names] = [new Map(), new Map(), new Map()];
  const add = (names: Names, name: string, path: string) => names.set(name, [...(names.get(name) ?? []), path]);
  for (const path of allPaths) {
    const loose = looseName(path);
    const stem = loose.replace(/\.[^./]+$/, "");
    add(byPath, loose, path);
    add(byStem, stem, path);
    for (const name of new Set([loose, stem])) add(byName, name.split("/").pop()!, path);
  }
  const lengths = [...new Set([...byPath.keys(), ...byStem.keys()].map((name) => name.length))];
  const longest = Math.max(...allPaths.map((path) => encodeURIComponent(path).length)) * 2;

  const used = new Set<string>();
  const queue = Object.values(files).map((text) => ({ text, isShared: false }));
  const use = (path: string) => {
    if (used.has(path)) return;
    used.add(path);
    if (Object.hasOwn(sharedTexts, path)) queue.push({ text: sharedTexts[path]!, isShared: true });
  };

  while (queue.length > 0) {
    const { text, isShared } = queue.pop()!;
    for (const at of placesAfter(text, "@project/")) {
      const rest = text.slice(at, at + longest);
      for (const said of new Set([looseName(rest), looseName(decoded(rest))])) {
        for (const length of lengths) {
          const name = said.slice(0, length);
          if (isNameEnd(said, length)) byPath.get(name)?.forEach(use);
          if (isQuote(said[length])) byStem.get(name)?.forEach(use);
        }
      }
    }
    for (const at of placesAfter(text, "project.url(")) {
      const said = text.slice(at + 1, at + 1 + longest);
      if (isQuote(text[at])) byPath.get(looseName(said.slice(0, said.indexOf(text[at]!))))?.forEach(use);
    }
    // Relative imports only count between shared files.
    if (!isShared) continue;
    for (const [, name] of text.matchAll(/\/([^/"'\n]+)["']/g)) byName.get(looseName(name!))?.forEach(use);
  }
  return used;
}
