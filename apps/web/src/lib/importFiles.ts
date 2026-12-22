import type { ArtifactKind } from "@atelier/shared";
import { toast } from "../components/ui.js";
import { getOrCreateSessionActor } from "./actor.js";
import { api } from "./api.js";
import { errorMessage, plural } from "./format.js";

const KIND_BY_EXT: Record<string, ArtifactKind> = {
  md: "markdown",
  markdown: "markdown",
  txt: "markdown",
  html: "html",
  htm: "html",
  tsx: "react",
  jsx: "react",
  svg: "svg",
  mmd: "mermaid",
  mermaid: "mermaid",
};

export const IMPORT_ACCEPT = Object.keys(KIND_BY_EXT)
  .map((e) => `.${e}`)
  .join(",");

function titleFor(name: string, content: string, kind: ArtifactKind): string {
  const inner =
    kind === "markdown"
      ? content.match(/^#\s+(.+)$/m)?.[1]
      : kind === "html"
        ? content.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
        : undefined;
  const fallback = name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
  return (inner?.trim() || fallback || "Untitled").slice(0, 200);
}

/** Turns dropped or picked files into artifacts, one each. Returns the slugs created. */
export async function importFiles(files: File[], project?: string): Promise<string[]> {
  const created: string[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const kind = KIND_BY_EXT[file.name.split(".").pop()?.toLowerCase() ?? ""];
    if (!kind) {
      skipped.push(file.name);
      continue;
    }
    try {
      const content = await file.text();
      const { artifact } = await api.createArtifact({
        title: titleFor(file.name, content, kind),
        kind,
        content,
        project,
        authorType: "human",
        authorLabel: getOrCreateSessionActor().label,
      });
      created.push(artifact.slug);
    } catch (err) {
      toast(`${file.name}: ${errorMessage(err, "import failed")}`, { error: true });
    }
  }
  if (skipped.length > 0) {
    toast(
      `Can't open ${skipped.length === 1 ? skipped[0] : plural(skipped.length, "file")} as an artifact. Add it to a project's shared files instead.`,
      { error: true }
    );
  } else if (created.length > 1) {
    toast(`Imported ${plural(created.length, "artifact")}`);
  }
  return created;
}
