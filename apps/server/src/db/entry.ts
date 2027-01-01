import { DEFAULT_ENTRY_FILE, kindOfFile, lookUp, type ArtifactKind } from "@atelier/shared";

const ENTRY_NAMES = ["index.html", "App.tsx", "App.jsx", "Scene.tsx", "slides.md", "index.md", "README.md"];

/** Picks what to open first, and the kind that goes with it, from the names of an artifact's files. */
export function inferEntry(paths: string[], kind?: ArtifactKind): { entryFile: string; kind: ArtifactKind } | null {
  const fits = (path: string) => {
    const natural = kindOfFile(path);
    if (!natural) return false;
    if (!kind || kind === natural) return true;
    if (kind === "deck") return natural === "markdown" || natural === "react";
    return kind === "3d" && natural === "react";
  };
  const usual = kind ? [DEFAULT_ENTRY_FILE[kind], ...ENTRY_NAMES] : ENTRY_NAMES;
  // A `.txt` is more often a note that comes with the rest.
  const other = paths.find((path) => fits(path) && !/\.txt$/i.test(path)) ?? paths.find(fits);
  const entryFile = usual.find((n) => paths.includes(n) && fits(n)) ?? other ?? (kind ? paths[0] : undefined);
  if (!entryFile) return null;
  return { entryFile, kind: kind ?? kindOfFile(entryFile)! };
}

/** Adds `content`, which is short for the text of the entry file, to the files that came with it. */
export function withContent(
  files: Record<string, string>,
  entryFile: string,
  content = lookUp(files, entryFile)
): Record<string, string> {
  if (content === undefined) return files;
  if ((lookUp(files, entryFile) ?? content) !== content) {
    throw new Error(`Conflicting inputs: both \`content\` and \`files["${entryFile}"]\` were provided with different text. Send only one.`);
  }
  return { ...files, [entryFile]: content };
}
