import { createHash } from "node:crypto";
import { posix } from "node:path";
import * as esbuild from "esbuild";

export interface BundleResult {
  code: string;
  css: string;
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
  if (lower.endsWith(".ts")) return "ts";
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".svg") || lower.endsWith(".md") || lower.endsWith(".txt")) return "text";
  return "js";
}

function resolveVirtualFile(files: Record<string, string>, candidate: string): string | null {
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

class BundleLruCache {
  private readonly map = new Map<string, BundleResult>();
  constructor(private readonly maxEntries = 128) {}

  get(key: string): BundleResult | undefined {
    const val = this.map.get(key);
    if (!val) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: BundleResult): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest) this.map.delete(oldest);
    }
  }
}

const cache = new BundleLruCache(128);

export async function bundleReactFiles(
  ownFiles: Record<string, string>,
  entryFile: string,
  shared: { texts: Record<string, string>; urls: Record<string, string> } = { texts: {}, urls: {} }
): Promise<BundleResult> {
  // Shared project sources join the virtual filesystem under `@project/`.
  const files = { ...ownFiles };
  for (const [path, text] of Object.entries(shared.texts)) files[`@project/${path}`] = text;

  const hash = createHash("sha256");
  hash.update(entryFile);
  for (const key of Object.keys(files).sort()) {
    hash.update("\0" + key + "\0" + (files[key] ?? ""));
  }
  for (const key of Object.keys(shared.urls).sort()) {
    hash.update("\0url\0" + key + "\0" + shared.urls[key]);
  }
  const cacheKey = hash.digest("hex");

  const hit = cache.get(cacheKey);
  if (hit) {
    return { ...hit, cached: true, compileMs: 0 };
  }

  const start = performance.now();
  const collectedCss: string[] = [];
  const externals = new Set<string>();

  const resolvedEntry = resolveVirtualFile(files, entryFile);
  if (!resolvedEntry) {
    throw new Error(`Entry file "${entryFile}" not found in artifact files.`);
  }

  const entrySpecifier = JSON.stringify(`./${resolvedEntry}`);
  const bootstrapCode = `
import React from "react";
import { createRoot } from "react-dom/client";
import * as EntryMod from ${entrySpecifier};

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

  const vfsPlugin: esbuild.Plugin = {
    name: "atelier-vfs",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === "__atelier_entry__") {
          return { path: "__atelier_entry__", namespace: "atelier-vfs" };
        }

        // Relative or root-relative virtual files
        if (args.path.startsWith(".") || args.path.startsWith("/") || args.path.startsWith("@project/")) {
          const baseDir =
            args.importer && args.importer !== "__atelier_entry__"
              ? posix.dirname(args.importer)
              : ".";
          const joined = args.path.startsWith("@project/")
            ? args.path
            : args.path.startsWith("/")
              ? args.path.slice(1)
              : posix.normalize(posix.join(baseDir, args.path));
          const found = resolveVirtualFile(files, joined);
          if (found) {
            if (found.toLowerCase().endsWith(".css")) {
              return { path: found, namespace: "atelier-css" };
            }
            return { path: found, namespace: "atelier-vfs" };
          }
          if (joined.startsWith("@project/")) {
            // Binary shared files import as their URL: `import model from "@project/robot.glb"`.
            const path = joined.slice("@project/".length);
            if (shared.urls[path]) return { path, namespace: "atelier-project-url" };
            return { errors: [{ text: `Shared project file not found: ${args.path}` }] };
          }
          // Treated as a package, it would fail to load in the browser and leave the page blank.
          return { errors: [{ text: `File not found: ${args.path}` }] };
        }

        // Bare npm imports -> rewrite to pinned ESM URL & keep external for browser ESM
        const esmUrl = resolveBareImportUrl(args.path);
        externals.add(args.path);
        return { path: esmUrl, external: true };
      });

      build.onLoad({ filter: /.*/, namespace: "atelier-project-url" }, (args) => ({
        contents: `export default ${JSON.stringify(shared.urls[args.path])};`,
        loader: "js",
      }));

      build.onLoad({ filter: /.*/, namespace: "atelier-css" }, (args) => {
        const cssText = files[args.path] ?? "";
        collectedCss.push(cssText);
        return { contents: "", loader: "js" };
      });

      build.onLoad({ filter: /.*/, namespace: "atelier-vfs" }, (args) => {
        if (args.path === "__atelier_entry__") {
          return { contents: bootstrapCode, loader: "tsx" };
        }
        const content = files[args.path];
        if (content === undefined) {
          return { errors: [{ text: `Virtual file not found: ${args.path}` }] };
        }
        return { contents: content, loader: inferLoader(args.path) };
      });
    },
  };

  const result = await esbuild.build({
    entryPoints: ["__atelier_entry__"],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "react",
    sourcemap: "inline",
    plugins: [vfsPlugin],
  });

  const jsOut = result.outputFiles.find((f) => f.path.endsWith(".js") || true)?.text ?? "";

  // Include any top-level styles.css / index.css if not explicitly imported
  for (const [path, text] of Object.entries(ownFiles)) {
    if (path.toLowerCase().endsWith(".css") && !collectedCss.includes(text)) {
      collectedCss.push(text);
    }
  }

  const bundleResult: BundleResult = {
    code: jsOut,
    css: collectedCss.join("\n"),
    externalImports: Array.from(externals).sort(),
    compileMs: Math.round((performance.now() - start) * 10) / 10,
    cached: false,
  };

  cache.set(cacheKey, bundleResult);
  return bundleResult;
}
