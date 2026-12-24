import type { ArtifactDetail } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import type { AtelierRepository } from "../db/repository.js";
import { collectResources } from "./resources.js";
import { renderSandboxHtml } from "./sandbox.js";

export interface ArtifactProblems {
  /** Why the artifact does not compile, with file and line. Viewers see an error instead of the app. */
  buildError?: string;
  /** References that will not load. */
  warnings?: string[];
}

const MAX_WARNINGS = 12;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|@project\/|$)/i;

const decode = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]!);
/** Built at runtime (`${name}`, `{{name}}`), so it cannot be checked. */
const isDynamic = (path: string) => /[{}<>]|\$\{/.test(path);

/** What a write would otherwise only reveal once someone opens the artifact. Never throws. */
export async function checkArtifact(
  repo: AtelierRepository,
  config: AtelierConfig,
  artifact: ArtifactDetail
): Promise<ArtifactProblems> {
  const out: ArtifactProblems = {};
  if (["react", "3d", "deck"].includes(artifact.kind)) {
    try {
      await renderSandboxHtml({
        artifact,
        resources: collectResources(repo, artifact, { publicOrigin: config.publicUrl, onlyReferenced: false }),
        config,
        nonce: "check",
        theme: "light",
        studioMode: false,
        publicOrigin: config.publicUrl,
      });
    } catch (err) {
      out.buildError = (err instanceof Error ? err.message : String(err)).slice(0, 4000);
    }
  }
  const warnings = findBrokenReferences(artifact);
  if (warnings.length > 0) out.warnings = warnings;
  return out;
}

export function findBrokenReferences(
  artifact: Pick<ArtifactDetail, "kind" | "entryFile" | "files" | "assets" | "projectFiles" | "project">
): string[] {
  const assets = new Set(artifact.assets.map((a) => a.filename));
  const shared = new Set(artifact.projectFiles.flatMap((f) => [f.path, f.path.replace(/\.[^./]+$/, "")]));
  const missingShared = new Set<string>();
  const missingAssets = new Set<string>();
  const unreachable = new Set<string>();

  const checkUrl = (raw: string) => {
    if (isDynamic(raw)) return;
    if (raw.startsWith("@project/")) {
      const path = decode(raw.slice("@project/".length).replace(/[?#].*$/, ""));
      if (!shared.has(path)) missingShared.add(path);
      return;
    }
    if (EXTERNAL.test(raw)) return;
    const path = decode(raw.replace(/[?#].*$/, "").replace(/^\.\//, ""));
    if (path in artifact.files || assets.has(path) || assets.has(path.replace(/^assets\//, ""))) return;
    unreachable.add(raw);
  };

  for (const [path, text] of Object.entries(artifact.files)) {
    if (/\.mdx?$/i.test(path)) {
      // Code samples often show paths that are not meant to resolve.
      const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
      matches(prose, /!\[[^\]\n]*\]\(<?([^)\s>]+)/g).forEach(checkUrl);
      continue;
    }
    if (/\.html?$/i.test(path)) {
      matches(text, /<(?:img|script|source|video|audio|iframe|embed)\b[^>]*?\ssrc\s*=\s*["']([^"']*)["']/gi).forEach(checkUrl);
      matches(text, /<link\b[^>]*?\shref\s*=\s*["']([^"']*)["']/gi).forEach(checkUrl);
    }
    for (const name of matches(text, /\bassets\.url\(\s*["']([^"']+)["']\s*\)/g)) {
      if (!assets.has(name)) missingAssets.add(name);
    }
    for (const name of matches(text, /\bproject\.url\(\s*["']([^"']+)["']\s*\)/g)) {
      const clean = name.replace(/^(@project\/|\.?\/)/, "");
      if (!shared.has(clean)) missingShared.add(clean);
    }
  }

  const warnings = [
    ...[...missingShared].map((path) =>
      artifact.project
        ? `@project/${path} is not in project "${artifact.project}" yet. Upload it with that exact path.`
        : `@project/${path} cannot load because this artifact is not in a project. Set \`project\`.`
    ),
    ...[...missingAssets].map((name) => `Asset "${name}" is not uploaded to this artifact yet.`),
    ...[...unreachable].map(
      (url) => `"${url}" will not load: no file or asset has that name. Upload it to this artifact, or use @project/<path>.`
    ),
  ];
  return warnings.length > MAX_WARNINGS
    ? [...warnings.slice(0, MAX_WARNINGS), `…and ${warnings.length - MAX_WARNINGS} more`]
    : warnings;
}

/** Compact result of a write: links and problems, never the content that was just sent. */
export async function artifactReceipt(repo: AtelierRepository, config: AtelierConfig, artifact: ArtifactDetail) {
  const studioUrl = `${config.publicUrl}/a/${artifact.slug}`;
  const apiUrl = `${config.publicUrl}/api/artifacts/${encodeURIComponent(artifact.slug)}`;
  return {
    id: artifact.id,
    slug: artifact.slug,
    title: artifact.title,
    kind: artifact.kind,
    entryFile: artifact.entryFile,
    version: artifact.latestVersion,
    visibility: artifact.visibility,
    project: artifact.project,
    filePaths: Object.keys(artifact.files),
    ...(await checkArtifact(repo, config, artifact)),
    studioUrl,
    embedUrl: `${studioUrl}?embed=1`,
    shareUrl: artifact.visibility === "private" ? null : `${config.publicUrl}/s/${artifact.slug}`,
    watchUrl: `${apiUrl}/wait`,
    filesUrl: `${apiUrl}/files/`,
  };
}
