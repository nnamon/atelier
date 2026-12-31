import { extname } from "node:path";
import { DEFAULT_ENTRY_FILE, type ArtifactKind } from "@atelier/shared";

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

/** Picks what to open first, and the kind that goes with it, from the names of an artifact's files. */
export function inferEntry(paths: string[], kind?: ArtifactKind): { entryFile: string; kind: ArtifactKind } | null {
  const fits = (path: string) => {
    const natural = KIND_BY_EXT[extname(path).toLowerCase()];
    if (!natural) return false;
    if (!kind || kind === natural) return true;
    if (kind === "deck") return natural === "markdown" || natural === "react";
    return kind === "3d" && natural === "react";
  };
  const usual = kind ? [DEFAULT_ENTRY_FILE[kind], ...ENTRY_NAMES] : ENTRY_NAMES;
  const entryFile = usual.find((n) => paths.includes(n) && fits(n)) ?? paths.find(fits) ?? (kind ? paths[0] : undefined);
  if (!entryFile) return null;
  return { entryFile, kind: kind ?? KIND_BY_EXT[extname(entryFile).toLowerCase()]! };
}

/** Adds `content`, which is short for the text of the entry file, to the files that came with it. */
export function withContent(files: Record<string, string>, entryFile: string, content = files[entryFile]): Record<string, string> {
  if (content === undefined) return files;
  if ((files[entryFile] ?? content) !== content) {
    throw new Error(`\`content\` is the text of "${entryFile}", but \`files\` has another one for it. Send only one of them.`);
  }
  return { ...files, [entryFile]: content };
}
