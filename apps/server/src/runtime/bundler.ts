import { createHash } from "node:crypto";
import { posix } from "node:path";
import { findFile, folderOf } from "@atelier/shared";
import * as esbuild from "esbuild";
import { dataUri } from "./resources.js";

/** The files of an artifact, and as `@project/<path>` those its project shares. */
export interface SourceFiles {
  texts: Record<string, string>;
  /** Where the ones that aren't text can be loaded from. */
  urls: Record<string, string>;
}

export interface BundleResult {
  code: string;
  /** The stylesheets it needs, by name and in order. */
  styles: string[];
  /** The files that are part of `code`. */
  files: string[];
  externalImports: string[];
  compileMs: number;
  cached: boolean;
}

const REACT_VERSION = "19.1.0";
const THREE_VERSION = "0.176.0";
const R3F_VERSION = "9.1.2";
const REACT_DEPS_QUERY = `deps=react@${REACT_VERSION},react-dom@${REACT_VERSION}`;
const R3F_FIBER_DEPS_QUERY = `deps=react@${REACT_VERSION},react-dom@${REACT_VERSION},three@${THREE_VERSION}`;
const R3F_ECOSYSTEM_DEPS_QUERY = `deps=react@${REACT_VERSION},react-dom@${REACT_VERSION},three@${THREE_VERSION},@react-three/fiber@${R3F_VERSION}`;

const PINNED_ESM_MAP: Record<string, string> = {
  react: `https://esm.sh/react@${REACT_VERSION}`,
  "react-dom": `https://esm.sh/react-dom@${REACT_VERSION}`,
  "react-dom/client": `https://esm.sh/react-dom@${REACT_VERSION}/client`,
  "react/jsx-runtime": `https://esm.sh/react@${REACT_VERSION}/jsx-runtime`,
  "react/jsx-dev-runtime": `https://esm.sh/react@${REACT_VERSION}/jsx-dev-runtime`,
  "lucide-react": `https://esm.sh/lucide-react@0.511.0?${REACT_DEPS_QUERY}`,
  three: `https://esm.sh/three@${THREE_VERSION}`,
  "@react-three/fiber": `https://esm.sh/@react-three/fiber@${R3F_VERSION}?${R3F_FIBER_DEPS_QUERY}`,
  "@react-three/drei": `https://esm.sh/@react-three/drei@10.0.8?${R3F_ECOSYSTEM_DEPS_QUERY}`,
  recharts: `https://esm.sh/recharts@2.15.3?${REACT_DEPS_QUERY}`,
  "framer-motion": `https://esm.sh/framer-motion@12.12.1?${REACT_DEPS_QUERY}`,
  d3: "https://esm.sh/d3@7.9.0",
  mermaid: "https://esm.sh/mermaid@11.6.0",
  katex: "https://esm.sh/katex@0.16.22",
};

const REACT_ECOSYSTEM_PREFIXES = [
  "@react-three/",
  "@radix-ui/",
  "@tanstack/",
  "recharts",
  "lucide-react",
  "framer-motion",
  "motion",
  "zustand",
  "jotai",
  "sonner",
];

export function resolveBareImportUrl(specifier: string): string {
  if (specifier.startsWith("https://") || specifier.startsWith("http://")) {
    return specifier;
  }
  if (PINNED_ESM_MAP[specifier]) {
    return PINNED_ESM_MAP[specifier]!;
  }
  // Subpath matches for three/examples/jsm/...
  if (specifier.startsWith("three/")) {
    return `https://esm.sh/three@${THREE_VERSION}/${specifier.slice("three/".length)}`;
  }
  // Any @react-three/* addon must share the exact pinned react, three, and @react-three/fiber singletons
  if (specifier.startsWith("@react-three/")) {
    return `https://esm.sh/${specifier}?${R3F_ECOSYSTEM_DEPS_QUERY}`;
  }
  const needsReactDeps = REACT_ECOSYSTEM_PREFIXES.some((p) => specifier.startsWith(p));
  return needsReactDeps
    ? `https://esm.sh/${specifier}?${REACT_DEPS_QUERY}`
    : `https://esm.sh/${specifier}`;
}

function inferLoader(filePath: string): esbuild.Loader {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return "tsx";
  if (/\.[cm]?ts$/.test(lower)) return "ts";
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".css")) return "css";
  if (/\.[cm]?js$/.test(lower) || !posix.basename(lower).includes(".")) return "js";
  return "text";
}

function resolveSource(files: Record<string, string>, candidate: string): string | null {
  const normalized = candidate.replace(/^\/+/, "");
  if (normalized in files) return normalized;
  const exts = [".tsx", ".ts", ".jsx", ".js", ".json", ".css"];
  for (const ext of exts) {
    if (`${normalized}${ext}` in files) return `${normalized}${ext}`;
  }
  for (const ext of exts) {
    if (`${normalized}/index${ext}` in files) return `${normalized}/index${ext}`;
  }
  return null;
}

/** The pages that were built or opened last, as many as fit into a total length of their code. */
export class BuiltPages {
  private readonly pages = new Map<string, BundleResult>();
  private length = 0;

  constructor(private readonly maxLength: number) {}

  get(key: string): BundleResult | undefined {
    const page = this.pages.get(key);
    if (page) {
      // The newest are last.
      this.pages.delete(key);
      this.pages.set(key, page);
    }
    return page;
  }

  set(key: string, page: BundleResult): void {
    this.remove(key);
    this.pages.set(key, page);
    this.length += page.code.length;
    for (const oldest of this.pages.keys()) {
      if (this.length <= this.maxLength) break;
      this.remove(oldest);
    }
  }

  private remove(key: string): void {
    this.length -= this.pages.get(key)?.code.length ?? 0;
    this.pages.delete(key);
  }
}

const cache = new BuiltPages(64 * 1024 * 1024);

const ENTRY = "__atelier_entry__.tsx";

export interface BundleOptions {
  /** The script that an imported stylesheet becomes. */
  styleScript: (name: string) => string;
  /** Where to load an SVG that is imported. Without this, its source is what a script gets. */
  svgAddress?: (name: string) => string;
  /** What is changed in a file before it is used. */
  prepare?: (name: string, text: string) => string;
  /** Where the page itself says that packages are. */
  importMap?: Record<string, string>;
  sourcemap?: "inline";
}

function inImportMap(name: string, map: Record<string, string>): string | undefined {
  if (Object.hasOwn(map, name)) return map[name];
  const folders = Object.keys(map).filter((key) => key.endsWith("/") && name.startsWith(key));
  const longest = folders.sort((a, b) => b.length - a.length)[0];
  return longest && map[longest] + name.slice(longest.length);
}

/**
 * Puts each of some scripts and the files it imports, directly or not, into one. Packages stay outside.
 *
 * A file that several of them import has to stay one module, because it may hold what they share. So that becomes a
 * module of its own, which each imports from the same `data:` URI.
 */
async function bundle({ texts, urls }: SourceFiles, entries: string[], opts: BundleOptions) {
  const { prepare = (_name, text) => text, importMap = {}, styleScript, svgAddress, sourcemap } = opts;
  const files = new Set<string>();
  const packages = new Set<string>();

  const plugin: esbuild.Plugin = {
    name: "atelier-files",
    setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path, importer, kind }) => {
        if (kind === "entry-point") return { path, namespace: "source" };

        if (path.startsWith(".") || path.startsWith("/") || path.startsWith("@project/")) {
          const joined = path.startsWith("@project/")
            ? path
            : path.startsWith("/")
              ? path.slice(1)
              : posix.normalize(posix.join(folderOf(importer), path));
          const source = resolveSource(texts, joined) ?? findFile(path, texts, folderOf(importer));
          if (source && svgAddress && /\.svg$/i.test(source)) return { path: source, namespace: "address" };
          if (source) return { path: source, namespace: /\.css$/i.test(source) ? "style" : "source" };
          // Everything else imports as its address: `import model from "@project/robot.glb"`.
          const other = findFile(path, urls, folderOf(importer));
          if (other) return { path: other, namespace: "address" };
          // Treated as a package, it would fail to load in the browser and leave the page blank.
          const text = joined.startsWith("@project/") ? "Shared project file not found" : "File not found";
          return { errors: [{ text: `${text}: ${path}` }] };
        }

        const mapped = inImportMap(path, importMap);
        const source = mapped && findFile(mapped, texts);
        if (source) return { path: source, namespace: "source" };
        packages.add(path);
        // The browser reads the page's import map as well.
        return { path: mapped ? path : resolveBareImportUrl(path), external: true };
      });

      build.onLoad({ filter: /.*/, namespace: "address" }, ({ path }) => ({
        contents: `export default ${JSON.stringify(urls[path] ?? svgAddress!(path))};`,
        loader: "js",
      }));
      build.onLoad({ filter: /.*/, namespace: "style" }, ({ path }) => ({ contents: styleScript(path), loader: "js" }));
      build.onLoad({ filter: /.*/, namespace: "source" }, ({ path }) => {
        files.add(path);
        return { contents: prepare(path, texts[path] ?? ""), loader: inferLoader(path) };
      });
    },
  };

  const options = {
    entryPoints: entries.map((name, i) => ({ in: name, out: `script-${i}` })),
    bundle: true,
    splitting: entries.length > 1,
    outdir: "/",
    write: false,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "react",
    sourcemap,
    logLevel: "silent",
    plugins: [plugin],
  } satisfies esbuild.BuildOptions;
  const result = await esbuild.build(options).catch(({ errors }: esbuild.BuildFailure) => {
    throw new Error(errors.map(describeError).join("\n"));
  });
  const outputs = new Map(result.outputFiles.map(({ path, text }) => [posix.basename(path), text]));
  const nameOf = new Map(entries.map((name, i) => [`script-${i}.js`, name]));
  const addresses = new Map<string, string | null>();
  /** An output with the others that it imports in place. */
  const complete = (output: string): string => {
    const code = outputs.get(output)!.replace(/"\.\/([\w.-]+\.js)"/g, (match, part: string) => {
      if (!outputs.has(part)) return match;
      if (!addresses.has(part)) {
        addresses.set(part, null);
        addresses.set(part, scriptUri(complete(part)));
      }
      const address = addresses.get(part);
      if (address === null) throw new Error("Scripts that load each other don't fit into one another.");
      return `"${address}"`;
    });
    const name = nameOf.get(output);
    return name && !sourcemap ? named(code, name) : code;
  };
  return { code: [...nameOf.keys()].map(complete), files: [...files], packages: [...packages].sort() };
}

export const scriptUri = (code: string): string => dataUri("text/javascript;charset=utf-8", code);

/** Errors in a script then give this as the place, instead of its whole address. */
export const named = (code: string, name: string): string => `${code}\n//# sourceURL=${encodeURI(name)}`;

function describeError({ text, location }: esbuild.Message): string {
  return location ? `${location.file.replace(/^source:/, "")}:${location.line}:${location.column}: ${text}` : text;
}

export async function bundleReactFiles({ texts, urls }: SourceFiles, entryFile: string): Promise<BundleResult> {
  const hash = createHash("sha256");
  hash.update(entryFile);
  for (const files of [texts, urls]) {
    for (const key of Object.keys(files).sort()) hash.update(`\0${key}\0${files[key]}`);
    hash.update("\0\0");
  }
  const cacheKey = hash.digest("hex");

  const hit = cache.get(cacheKey);
  if (hit) {
    return { ...hit, cached: true, compileMs: 0 };
  }

  const start = performance.now();
  const resolvedEntry = resolveSource(texts, entryFile);
  if (!resolvedEntry) {
    throw new Error(`Entry file "${entryFile}" not found in artifact files.`);
  }

  const bootstrapCode = `
import React from "react";
import { createRoot } from "react-dom/client";
import * as EntryMod from ${JSON.stringify(`./${resolvedEntry}`)};

const mod: Record<string, any> = EntryMod as Record<string, any>;
const Component = mod["default"] ?? mod["App"] ?? mod["Scene"] ?? mod["Deck"] ?? Object.values(mod).find((v) => typeof v === "function");
const rootEl = document.getElementById("atelier-root");
if (rootEl) {
  if (Component) {
    createRoot(rootEl).render(React.createElement(Component));
  } else if (typeof mod["mount"] === "function") {
    mod["mount"](rootEl);
  } else {
    rootEl.textContent = "No default React component export found in " + ${JSON.stringify(resolvedEntry)};
  }
}
`;

  const styles = new Set<string>();
  const { code, files, packages } = await bundle({ texts: { ...texts, [ENTRY]: bootstrapCode }, urls }, [ENTRY], {
    styleScript(name) {
      styles.add(name);
      return "";
    },
    sourcemap: "inline",
  });
  // Its own stylesheets count even if nothing imports them.
  for (const name of Object.keys(texts)) if (/\.css$/i.test(name) && !name.startsWith("@project/")) styles.add(name);

  const bundleResult: BundleResult = {
    code: code[0]!,
    styles: [...styles],
    files: files.filter((name) => name !== ENTRY),
    externalImports: packages,
    compileMs: Math.round((performance.now() - start) * 10) / 10,
    cached: false,
  };

  cache.set(cacheKey, bundleResult);
  return bundleResult;
}

/** Module scripts, each in one with the files it imports. */
export async function bundleModules(files: SourceFiles, names: string[], opts: BundleOptions): Promise<string[]> {
  return (await bundle(files, names, opts)).code;
}
