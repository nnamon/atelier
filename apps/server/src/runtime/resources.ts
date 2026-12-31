import type { ArtifactDetail } from "@atelier/shared";
import type { AtelierRepository } from "../db/repository.js";
import type { SourceFiles } from "./bundler.js";

const MAX_INLINE_TOTAL_BYTES = 40 * 1024 * 1024;

export function dataUri(mimeType: string, content: Uint8Array | string): string {
  return `data:${mimeType};base64,${Buffer.from(content as Uint8Array).toString("base64")}`;
}

/** Everything an artifact can load by name. */
export function collectResources(
  repo: AtelierRepository,
  artifact: ArtifactDetail,
  opts: {
    publicOrigin: string;
    /** Expose only the shared files this artifact references (public shares and exports). */
    onlyReferenced: boolean;
    /** Embed bytes instead of URLs so a downloaded file keeps working without the server. */
    inline?: boolean;
  }
): SourceFiles {
  // They can be many megabytes, and only what names them has a use for them.
  const namesShared = Object.values(artifact.files).some((text) => text.includes("@project/"));
  const sharedTexts = artifact.project && namesShared ? repo.projects.readTextFiles(artifact.project) : {};
  const used = opts.onlyReferenced ? repo.usedProjectPaths(artifact) : null;
  const shared = artifact.projectFiles.filter((f) => !used || used.has(f.path));

  // Unlike the rest, these characters mean something in a stylesheet or a quoted attribute.
  const address = (url: string) => opts.publicOrigin + url.replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  const urls: Record<string, string> = {};
  const texts = { ...artifact.files };
  for (const asset of artifact.assets) urls[asset.filename] = address(asset.url);
  for (const file of shared) {
    urls[`@project/${file.path}`] = address(file.url);
    if (Object.hasOwn(sharedTexts, file.path)) texts[`@project/${file.path}`] = sharedTexts[file.path]!;
  }
  if (!opts.inline) return { texts, urls };

  let budget = MAX_INLINE_TOTAL_BYTES;
  const embed = (name: string, mimeType: string, bytes: Uint8Array | undefined) => {
    if (!bytes || bytes.byteLength > budget) return;
    budget -= bytes.byteLength;
    urls[name] = dataUri(mimeType, bytes);
  };
  for (const asset of repo.getAssetBytesList(artifact.id)) embed(asset.filename, asset.mimeType, asset.bytes);
  for (const file of shared) {
    embed(`@project/${file.path}`, file.mimeType, repo.projects.readFile(artifact.project!, file.path)?.bytes);
  }
  return { texts, urls };
}
