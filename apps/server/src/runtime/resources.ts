import type { ArtifactDetail } from "@atelier/shared";
import type { AtelierRepository } from "../db/repository.js";

/** Everything outside an artifact's own files that its sandbox can load. */
export interface SandboxResources {
  /** Binary assets attached to the artifact: filename -> absolute URL. */
  assets: Record<string, string>;
  /** Files shared through the project: path -> absolute URL. */
  projectUrls: Record<string, string>;
  /** Source of shared text files, so `import x from "@project/data.json"` can be bundled. */
  projectTexts: Record<string, string>;
}

const MAX_INLINE_TOTAL_BYTES = 40 * 1024 * 1024;

function dataUri(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
}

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
): SandboxResources {
  const texts = artifact.project ? repo.projects.readTextFiles(artifact.project) : {};
  const used = opts.onlyReferenced ? repo.usedProjectPaths(artifact) : null;
  const shared = artifact.projectFiles.filter((f) => !used || used.has(f.path));

  const out: SandboxResources = {
    assets: Object.fromEntries(artifact.assets.map((a) => [a.filename, `${opts.publicOrigin}${a.url}`])),
    projectUrls: Object.fromEntries(shared.map((f) => [f.path, `${opts.publicOrigin}${f.url}`])),
    projectTexts: Object.fromEntries(
      shared.filter((f) => texts[f.path] !== undefined).map((f) => [f.path, texts[f.path]!])
    ),
  };
  if (!opts.inline) return out;

  let budget = MAX_INLINE_TOTAL_BYTES;
  for (const asset of repo.getAssetBytesList(artifact.id)) {
    if (asset.bytes.byteLength > budget) continue;
    budget -= asset.bytes.byteLength;
    out.assets[asset.filename] = dataUri(asset.mimeType, asset.bytes);
  }
  for (const file of shared) {
    const payload = repo.projects.readFile(artifact.project!, file.path);
    if (!payload || payload.bytes.byteLength > budget) continue;
    budget -= payload.bytes.byteLength;
    out.projectUrls[file.path] = dataUri(file.mimeType, payload.bytes);
  }
  return out;
}

function decode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Rewrites `@project/<path>` inside quoted HTML attributes, JS strings, and CSS `url(...)`. */
export function rewriteProjectUrls(source: string, projectUrls: Record<string, string>): string {
  if (!source.includes("@project/")) return source;
  return source.replace(
    /(["'`(])@project\/([^"'`)\s?#]+)/g,
    (match, open: string, path: string) => {
      const url = projectUrls[path] ?? projectUrls[decode(path)];
      return url ? `${open}${url}` : match;
    }
  );
}

/** Points `src`, `href`, `poster` and CSS `url(...)` at an attached asset of that name, as Markdown does. */
export function rewriteHtmlAssetUrls(html: string, assets: Record<string, string>): string {
  if (Object.keys(assets).length === 0) return html;
  return html.replace(
    /(\s(?:src|href|poster)\s*=\s*["']|url\(\s*["']?)([^"'()\s]+)/gi,
    (match, open: string, target: string) => {
      const name = decode(target.replace(/^\.\//, ""));
      const url = Object.hasOwn(assets, name) ? assets[name] : assets[name.replace(/^assets\//, "")];
      return url ? `${open}${url}` : match;
    }
  );
}

/** Rewrites Markdown image/link targets that name an attached asset or a shared project file. */
export function rewriteMarkdownUrls(source: string, resources: SandboxResources): string {
  return source.replace(/(\]\()(<?)([^)\s>]+)(>?)/g, (match, open: string, lt: string, target: string, gt: string) => {
    const clean = decode(target.replace(/^\.?\//, ""));
    const url = clean.startsWith("@project/")
      ? resources.projectUrls[clean.slice("@project/".length)]
      : (resources.assets[clean] ?? resources.assets[clean.replace(/^assets\//, "")]);
    return url ? `${open}${lt}${url}${gt}` : match;
  });
}
