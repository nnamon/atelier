import { findFile, leadsElsewhere, looseName, type ArtifactDetail } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import type { AtelierRepository } from "../db/repository.js";
import type { SourceFiles } from "./bundler.js";
import { PageFiles } from "./page.js";
import { collectResources } from "./resources.js";
import { renderSandboxHtml } from "./sandbox.js";

export interface ArtifactProblems {
  /** Why the artifact does not compile, with file and line. Viewers see an error instead of the app. */
  buildError?: string;
  /** References that will not load. */
  warnings?: string[];
}

const MAX_WARNINGS = 12;
/**
 * The patterns used with this must not search the rest of a text again and again for the end of something that is never
 * closed: everybody waits while the server does that.
 */
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]!);
const hostOf = (address: string) => address.replace(/^(?:https?:)?\/\//i, "").replace(/[/?#].*$/s, "").toLowerCase();
/** Built at runtime (`${name}`, `{{name}}`), so it cannot be checked. */
const isDynamic = (address: string) => /[{}<>]/.test(address);

/** What a write would otherwise only reveal once someone opens the artifact. Never throws. */
export async function checkArtifact(
  repo: AtelierRepository,
  config: AtelierConfig,
  artifact: ArtifactDetail
): Promise<ArtifactProblems> {
  const out: ArtifactProblems = {};
  const resources = collectResources(repo, artifact, { publicOrigin: config.publicUrl, onlyReferenced: false });
  if (["react", "3d", "deck"].includes(artifact.kind)) {
    try {
      await renderSandboxHtml({
        artifact,
        resources,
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
  const warnings = await findWarnings(artifact, resources, config);
  if (warnings.length > 0) out.warnings = warnings.slice(0, MAX_WARNINGS);
  if (warnings.length > MAX_WARNINGS) out.warnings!.push(`…and ${warnings.length - MAX_WARNINGS} more`);
  return out;
}

async function findWarnings(artifact: ArtifactDetail, files: SourceFiles, config: AtelierConfig): Promise<string[]> {
  const { [artifact.entryFile]: main = "", ...others } = artifact.files;
  const isPage = artifact.kind === "html" || artifact.kind === "svg";
  const names = { ...others, ...files.urls };
  const shared = new Set(artifact.projectFiles.flatMap((f) => [f.path, f.path.replace(/\.[^./]+$/, "")]).map(looseName));
  const missing = new Set<string>();
  const problems = new Set<string>();
  const blocked = new Set<string>();

  const look = (address: string) => {
    if (!leadsElsewhere(address) && !isDynamic(address) && !findFile(address, names)) missing.add(address);
  };
  const sites = config.sandboxOffline ? [] : [...config.allowedCdns.map(hostOf), "fonts.googleapis.com"];
  const ownHost = hostOf(config.publicUrl);
  const lookAtSite = (address: string) => {
    const host = hostOf(address);
    const isAllowed = (site: string) =>
      site === host ||
      (site.startsWith("*") && host.endsWith(site.slice(1))) ||
      // A scheme source. In a CSP, `http:` also allows https.
      site === "http:" ||
      (site === "https:" && !/^http:/i.test(address));
    if (host !== ownHost && !isDynamic(host) && !sites.some(isAllowed)) blocked.add(host);
  };

  /** What the browser runs, and what a document says outside of its code samples. */
  let scripts: string[] = Object.entries(others).flatMap(([path, text]) => (/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) ? [text] : []));
  const page = new PageFiles(files, artifact.entryFile);
  await page.bundleModules(isPage ? main : "");
  page.problems.forEach((problem) => problems.add(problem));
  if (isPage) {
    page.missingIn(main).forEach((address) => missing.add(address));
    const markup = main.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
    scripts = [...scripts, ...matches(markup, /<script\b[^>]*(?:>|$)([\s\S]*?)(?:<\/script|$)/gi)];

    for (const address of matches(markup.replace(/<script\b[\s\S]*?(?:<\/script|$)/gi, ""), /<a\b[^<>]*?\shref\s*=\s*["']([^"']+)["']/gi)) {
      const target = address.replace(/[?#].*$/, "").replace(/^\.\//, "");
      if (leadsElsewhere(address) || !/\.html?$/i.test(target) || target === artifact.entryFile) continue;
      problems.add(
        `The link to "${address}" will not work: an artifact is one page. Make that page an artifact of its own and link to /a/<its slug>.`
      );
    }
    matches(markup, /<(?:script|iframe)\b[^<>]*?\ssrc\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/gi).forEach(lookAtSite);
    matches(markup, /<link\b(?=[^<>]*stylesheet)[^<>]*?\shref\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/gi).forEach(lookAtSite);
    for (const text of matches(markup, /<script\b[^<>]*\bimportmap\b[^<>]*>([\s\S]*?)(?:<\/script|$)/gi)) {
      matches(text, /:\s*"(https?:\/\/[^"]+)"/g).forEach(lookAtSite);
    }
    for (const text of [main, ...Object.values(others)]) {
      matches(text, /@import\s+(?:url\(\s*)?["']?((?:https?:)?\/\/[^"')\s;]+)/gi).forEach(lookAtSite);
    }
  } else {
    scripts.push(...(/\.mdx?$/i.test(artifact.entryFile) ? [] : [main]));
    for (const [path, text] of Object.entries(artifact.files)) {
      if (!/\.mdx?$/i.test(path)) continue;
      const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
      matches(prose, /!\[[^[\]\n]*\]\(<?([^)\s>]+)/g).forEach(look);
    }
  }

  const missingAssets = new Set<string>();
  for (const text of scripts) {
    matches(text, /\b(?:fetch|importScripts)\(\s*["'`](https?:\/\/[^"'`]+)["'`]/g).forEach(lookAtSite);
    matches(text, /\b(?:from|import)\s*(?:\(\s*)?["'](https?:\/\/[^"']+)["']/g).forEach(lookAtSite);
    matches(text, /\b(?:fetch|new\s+(?:Worker|Audio))\(\s*["'`]([^"'`]+)["'`]/g).forEach(look);
    matches(text, /\bimport(?:Scripts)?\(\s*["'`](\.{0,2}\/[^"'`]+)["'`]/g).forEach(look);
    matches(text, /\.open\(\s*["'`]GET["'`]\s*,\s*["'`]([^"'`]+)["'`]/gi).forEach(look);
    for (const name of matches(text, /\bassets\.url\(\s*["']([^"']+)["']\s*\)/g)) {
      if (!Object.hasOwn(names, name) && !findFile(name, names)) missingAssets.add(name);
    }
    for (const name of matches(text, /\bproject\.url\(\s*["']([^"']+)["']\s*\)/g)) {
      const path = name.replace(/^(@project\/|\.?\/)/, "");
      if (!shared.has(looseName(path))) missing.add(`@project/${path}`);
    }
  }

  if (blocked.size > 0) {
    const allowed = ["their own files", "their project", ...sites].join(", ");
    problems.add(`Blocked: ${[...blocked].join(", ")}. Pages load scripts, styles, frames and data only from ${allowed}.`);
  }
  return [
    ...[...missing].map((address) => {
      if (!address.startsWith("@project/")) {
        return `"${address}" will not load: no file or asset has that name. Upload it to this artifact, or use @project/<path>.`;
      }
      return artifact.project
        ? `${address} is not in project "${artifact.project}" yet. Upload it with that exact path.`
        : `${address} cannot load because this artifact is not in a project. Set \`project\`.`;
    }),
    ...[...missingAssets].map((name) => `Asset "${name}" is not uploaded to this artifact yet.`),
    ...problems,
  ];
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
