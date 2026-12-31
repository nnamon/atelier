import { findFile, folderOf, leadsElsewhere } from "@atelier/shared";
import { inferMimeFromFilename } from "../db/mime.js";
import { bundleModules, named, scriptUri, type BundleOptions, type SourceFiles } from "./bundler.js";
import { dataUri } from "./resources.js";

const ATTRIBUTES = String.raw`[^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*`;
/**
 * A comment, an element whose content isn't HTML (its start tag, name and content), or the start tag of any other. What
 * is never closed goes on until the end of the page.
 */
const MARKUP = new RegExp(
  String.raw`<!--[\s\S]*?(?:-->|$)|(<(script|style|textarea|title)\b${ATTRIBUTES}(?:>|$))([\s\S]*?)(?=</\2\s*>|$)|<[a-z]${ATTRIBUTES}(?:>|$)`,
  "gi"
);
const ATTRIBUTE = /(\s)([^\s"'<>/=]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

const DYNAMIC_IMPORT = /(\bimport(?:Scripts)?\(\s*["'])([^"'\s]+)(["']\s*\))/g;
const WORKER = /\bnew\s+Worker\(\s*(?:new\s+URL\(\s*)?["']([^"'\s]+)["']/g;
const FETCH = /(\bfetch\(\s*["'])([^"'\s]+)(["'])/g;
/** Whether a module script needs another file, going by what it looks like. */
const IMPORTS_FILE = /(?:\bfrom|\bimport)\s*(?:\(\s*)?["'](?:\.{0,2}\/|@project\/)/;

const isScript = (name: string) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(name);
const isPage = (name: string) => /\.html?$/i.test(name);

const ENTITIES: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&apos;": "'" };
const decodeEntities = (text: string) => text.replace(/&(?:amp|quot|#39|apos);/g, (entity) => ENTITIES[entity]!);

/** The value of an attribute in a start tag. */
function attributeOf(tag: string, name: string): string | undefined {
  for (const [, , key, , a, b, c] of tag.matchAll(ATTRIBUTE)) if (key!.toLowerCase() === name) return a ?? b ?? c;
  return undefined;
}

function typeOf(name: string): string {
  const type = inferMimeFromFilename(name);
  if (type === "application/octet-stream") return "text/plain;charset=utf-8";
  return type.startsWith("text/") ? `${type};charset=utf-8` : type;
}

/** Whether an attribute makes the browser load something, rather than wait for a click. */
function loads(element: string, attribute: string): boolean {
  if (attribute === "src" || attribute === "poster") return true;
  if (attribute === "data") return element === "object";
  return /^(?:xlink:)?href$/.test(attribute) && !["a", "area", "base", "use"].includes(element);
}

/**
 * Gives a page the files it names.
 *
 * It runs from memory and in a sandbox, so there is no folder a browser could look in. What its HTML and CSS load is put
 * in place as a `data:` URI. The elements stay as they were written, and with them all that depends on how, such as
 * `defer` or `onload`. `files.client.js` does the same for what the page asks for once it runs.
 */
export class PageFiles {
  /** All that can be asked for. */
  private readonly names: Record<string, unknown>;
  private readonly hasOwnFiles: boolean;
  private readonly embedded = new Map<string, string>();
  /** Module scripts with everything they import: files by name, and scripts in the page by their text. */
  private readonly modules = new Map<string, string>();
  /** The files that run as workers, going by what scripts say. */
  readonly workers = new Set<string>();
  /** Why a module script cannot run. */
  readonly problems: string[] = [];
  /** What the page is certain to load, but nothing has that name. */
  readonly missing = new Set<string>();

  constructor(
    private readonly files: SourceFiles,
    mainFile: string
  ) {
    this.names = { ...files.texts, ...files.urls };
    delete this.names[mainFile];
    this.hasOwnFiles = Object.keys(this.names).some((name) => !name.startsWith("@project/"));
  }

  private asksForFiles(source: string): boolean {
    return this.hasOwnFiles || source.includes("@project/");
  }

  /** The artifact's own files that a script may ask for, with their addresses. */
  ownFiles(isLeftOut: (name: string) => boolean = () => false): Record<string, string> {
    const own = Object.keys(this.names).filter((name) => !name.startsWith("@project/") && !isLeftOut(name));
    return Object.fromEntries(own.map((name) => [name, this.addressOf(name)]));
  }

  sharedFiles(): Record<string, string> {
    const shared = Object.entries(this.files.urls).filter(([name]) => name.startsWith("@project/"));
    return Object.fromEntries(shared.map(([name, url]) => [name.slice("@project/".length), url]));
  }

  /** Where to load the file that `address` means, when it is written in a file in `folder`. */
  urlOf(address: string, folder = ""): string | undefined {
    const name = findFile(address, this.names, folder);
    const url = name && this.addressOf(name);
    return url ? url + (address.match(/#.*$/)?.[0] ?? "") : undefined;
  }

  private required(address: string, folder: string): string | undefined {
    const url = this.urlOf(address, folder);
    // Templates have places in them that a script fills in.
    if (!url && !leadsElsewhere(address) && !/[{}<>]/.test(address)) this.missing.add(address);
    return url;
  }

  private addressOf(name: string): string {
    const { texts, urls } = this.files;
    // Only what is embedded may run or bring styles, and finds what it names itself.
    if (texts[name] === undefined || (urls[name] && !isScript(name) && !isPage(name) && !/\.css$/i.test(name))) return urls[name]!;
    let url = this.embedded.get(name);
    if (url === undefined) {
      // Two files can lead to each other.
      this.embedded.set(name, "");
      url = isScript(name) ? scriptUri(this.scriptFile(name, texts[name])) : dataUri(typeOf(name), this.prepared(name, texts[name]));
      this.embedded.set(name, url);
    }
    return url;
  }

  private prepared(name: string, text: string): string {
    if (/\.css$/i.test(name)) return this.css(text, folderOf(name));
    return isPage(name) ? this.html(text, folderOf(name)) : text;
  }

  private scriptFile(name: string, text: string): string {
    const code = this.modules.get(name) ?? named(this.script(text, name), name);
    // `files.client.js` can't reach into a worker.
    return this.workers.has(name) ? this.inPlace(code, FETCH, name) : code;
  }

  /** Replaces the second group of a pattern, an address, by where that leads. */
  private inPlace(source: string, pattern: RegExp, name: string): string {
    return source.replace(pattern, (match, open: string, address: string, end: string) => {
      const url = this.urlOf(address, folderOf(name));
      return url ? open + url + end : match;
    });
  }

  css(source: string, folder = ""): string {
    return source
      .replace(/(@import\s+)(["'])([^"']+)\2/gi, (match, start: string, _quote, address: string) => {
        const url = this.required(address, folder);
        return url ? `${start}"${url}"` : match;
      })
      .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^"'()\s]+))\s*\)/gi, (match, a?: string, b?: string, c?: string) => {
        const url = this.required((a ?? b ?? c)!, folder);
        return url ? `url(${url})` : match;
      });
  }

  private script(source: string, name = ""): string {
    return this.inPlace(this.strings(source, name), DYNAMIC_IMPORT, name);
  }

  /** What a script has in its strings: `"@project/a.png"`, `'<img src="a.png">'`, `"url(a.png)"`. The rest shows when it runs. */
  private strings(source: string, name: string): string {
    const { urls } = this.files;
    return source
      .replace(/(["'`(])(@project\/[^"'`)\s?#]+)/g, (match, open: string, address: string) => {
        const file = findFile(address, urls);
        return file ? open + urls[file] : match;
      })
      .replace(/(\s(?:src|href|poster)\s*=\s*["'])([^"'\s]+)/gi, (match, open: string, address: string) => {
        const file = findFile(address, urls);
        return file ? open + urls[file] : match;
      })
      .replace(/(url\(\s*["']?)([^"'()\s]+)/gi, (match, open: string, address: string) => {
        const url = this.urlOf(address);
        return url ? open + url : match;
      })
      // A worker has no document, and is nowhere.
      .replace(/\bimport\.meta\.url\b/g, () => `new URL(${JSON.stringify(encodeURI(name))}, self.document?.baseURI ?? "file:///").href`);
  }

  html(source: string, folder = ""): string {
    return this.asksForFiles(source) ? this.markup(source, folder) : source;
  }

  /** What the page of an artifact loads but doesn't have. */
  missingIn(source: string): string[] {
    this.markup(source, "");
    return [...this.missing];
  }

  private markup(source: string, folder: string): string {
    return source.replace(MARKUP, (match, tag?: string, element?: string, text = "") => {
      if (match.startsWith("<!--")) return match;
      if (!tag) return this.tag(match, folder);
      switch (element!.toLowerCase()) {
        case "style":
          return this.tag(tag, folder) + this.css(text, folder);
        case "script":
          return this.tag(tag, folder) + (this.modules.get(text)?.replace(/<\/script/gi, "<\\/script") ?? this.script(text));
        default:
          return match;
      }
    });
  }

  private tag(source: string, folder: string): string {
    const element = source.match(/^<([^\s/>]+)/)![1]!.toLowerCase();
    let isOwnScript = false;
    const out = source.replace(ATTRIBUTE, (match, space: string, name: string, equals: string, a?: string, b?: string, c?: string) => {
      const attribute = name.toLowerCase();
      const value = decodeEntities((a ?? b ?? c)!);
      const replaceBy = (next: string | undefined) =>
        next === undefined || next === value ? match : `${space}${name}${equals}"${next.replace(/"/g, "&quot;")}"`;
      if (attribute === "style") return replaceBy(this.css(value, folder));
      if (attribute === "srcset" || attribute === "imagesrcset") {
        return replaceBy(value.replace(/(^|,)(\s*)([^\s,]+)/g, (part, comma, gap, address) => {
          const url = this.required(address, folder);
          return url ? comma + gap + url : part;
        }));
      }
      if (loads(element, attribute)) {
        // Nobody notices if there is no icon.
        const isOptional = element === "link" && !/stylesheet|preload/i.test(attributeOf(source, "rel") ?? "");
        const url = isOptional ? this.urlOf(value, folder) : this.required(value, folder);
        isOwnScript ||= element === "script" && Boolean(url);
        return replaceBy(url);
      }
      // A link to a text file keeps its name, for `files.client.js` to download it under. Any other attribute is up to a script.
      const file = findFile(value, this.files.urls);
      return element === "a" || element === "area" || value.startsWith("@project/") ? replaceBy(file && this.files.urls[file]) : match;
    });
    // Without this Firefox gives no details about errors in it.
    return isOwnScript && attributeOf(source, "crossorigin") === undefined ? out.replace(/^<script/i, "$& crossorigin") : out;
  }

  /** Names in Markdown: `![Logo](logo.png)`, `[Report](report.pdf)`. */
  markdown(source: string): string {
    return source.replace(/(\]\(<?)([^)\s>]+)/g, (match, open: string, address: string) => {
      const file = findFile(address, this.names);
      // As above, a link to a text file keeps its name.
      const isWanted = file && (this.files.urls[file] || typeOf(file).startsWith("image/"));
      return isWanted ? open + this.urlOf(address) : match;
    });
  }

  /**
   * Browsers look for what a module script imports next to its own address, and there is nothing next to a `data:` URI.
   * So this puts each such script of a page, and each worker, into one with everything it imports.
   */
  async bundleModules(source = ""): Promise<void> {
    if (!this.asksForFiles(source) && !IMPORTS_FILE.test(source)) return;
    const importMap: Record<string, string> = {};
    /** By name. The ones in the page itself get one here. */
    const scripts = new Map<string, string>();
    let inlineCount = 0;
    const { texts } = this.files;
    const addFile = (address: string, folder = "") => {
      const name = findFile(address, texts, folder);
      if (name && isScript(name)) scripts.set(name, texts[name]!);
    };
    const addImported = (text: string, folder = "") => {
      for (const [, , address] of text.matchAll(DYNAMIC_IMPORT)) addFile(address!, folder);
    };
    const addWorkers = (text: string, folder = "") => {
      for (const [, address] of text.matchAll(WORKER)) {
        const name = findFile(address!, texts, folder);
        if (!name) continue;
        this.workers.add(name);
        addFile(name);
      }
    };

    for (const [name, text] of Object.entries(texts)) if (isScript(name)) addWorkers(text, folderOf(name));
    for (const [, tag, element, text = ""] of source.matchAll(MARKUP)) {
      if (element?.toLowerCase() !== "script") continue;
      addWorkers(text);
      const type = attributeOf(tag!, "type")?.toLowerCase();
      const src = attributeOf(tag!, "src");
      if (type === "importmap") {
        try {
          Object.assign(importMap, JSON.parse(text).imports);
        } catch {
          // The browser says so.
        }
      } else if (type === "module") {
        if (src) addFile(src);
        else scripts.set(`inline-script-${++inlineCount}.js`, text);
      } else if (src) {
        const name = findFile(src, texts);
        if (name) addImported(texts[name]!, folderOf(name));
      } else {
        addImported(text);
      }
    }

    const isInline = (name: string) => texts[name] === undefined;
    const mapsFiles = Object.values(importMap).some((target) => findFile(target, texts) || target.startsWith("."));
    const needsOthers = (name: string) => mapsFiles || !/\.m?js$/i.test(name) || IMPORTS_FILE.test(scripts.get(name)!);
    const opts: BundleOptions = {
      prepare: (name, text) => (isScript(name) ? this.strings(text, isInline(name) ? "" : name) : text),
      styleScript: (name) => {
        const link = JSON.stringify({ rel: "stylesheet", href: this.addressOf(name) });
        return `document.head.append(Object.assign(document.createElement("link"), ${link}));`;
      },
      svgAddress: (name) => this.addressOf(name),
      importMap,
    };
    const bundle = async (names: string[]) => {
      const bundled = await bundleModules({ ...this.files, texts: { ...Object.fromEntries(scripts), ...texts } }, names, opts);
      names.forEach((name, i) => this.modules.set(isInline(name) ? scripts.get(name)! : name, bundled[i]!));
    };
    const bundleAlone = (name: string) =>
      bundle([name]).catch((err: Error) => this.problems.push(`A module script will not run. ${err.message}`));

    const names = [...scripts.keys()];
    if (!names.some(needsOthers)) return;
    // Workers share nothing with the page. Any other script can also be one that the rest import.
    const inPage = names.filter((name) => !this.workers.has(name) && (needsOthers(name) || !isInline(name)));
    await Promise.all([
      ...names.filter((name) => this.workers.has(name) && needsOthers(name)).map(bundleAlone),
      // If one can't be bundled, the others still can.
      inPage.length > 0 && bundle(inPage).catch(() => Promise.all(inPage.map(bundleAlone))),
    ]);
  }
}
