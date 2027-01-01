/**
 * Inlined by `sandbox.ts` into an artifact that has files besides its main one, before anything of the page itself runs.
 *
 * What the page's HTML and CSS name is in place already (see `page.ts`). This finds the files for whatever the page asks
 * for by name once it runs, and hides that they have other addresses: a script that has set a picture to `sun.svg` can
 * count on reading that again.
 */

/** Where a browser would look, before the page can say otherwise with a `<base>`. */
const FOLDER = new URL(".", document.baseURI);
const FILES = new Map([
  ...Object.entries(CFG.assets),
  ...Object.entries(CFG.projectFiles).map(([path, url]) => [`@project/${path}`, url]),
]);
const NAMES = new Map([...FILES].map(([name, url]) => [url, name]));
/** Macs and Windows computers ignore case, and how an accent is put together. */
const looseName = (name) => name.normalize().toLowerCase();
const LOOSE_NAMES = new Map([...FILES.keys()].map((name) => [looseName(name), name]));

const readAttribute = Element.prototype.getAttribute;
const nativeFetch = window.fetch;
const nativeClick = HTMLElement.prototype.click;

/** What an address leads to below the page's folder. */
function pathOf(address) {
  let path = address.replace(/[?#].*$/s, "");
  if (!path.startsWith("@project/")) {
    const { protocol, host, pathname } = new URL(address, document.baseURI);
    if (protocol !== FOLDER.protocol || host !== FOLDER.host) return "";
    path = pathname.startsWith(FOLDER.pathname) ? pathname.slice(FOLDER.pathname.length) : pathname.slice(1);
  }
  return decodeURIComponent(path);
}

/** The file that the page means by an address, and where that is. Goes by the same rules as `findFile` on the server. */
function findFile(address) {
  const text = String(address).trim();
  if (NAMES.has(text)) return { name: NAMES.get(text), url: text };
  if (/^(data|blob|about|javascript):/i.test(text)) return null;
  let path = "";
  try {
    path = pathOf(text);
  } catch {
    // Not an address, or a literal % in it.
  }
  const names = path.startsWith("@project/")
    ? [path]
    : [path, path.replace(/^assets\//, ""), path.replaceAll("/", "_"), path.replace(/^.*\//, "")];
  const name =
    names.find((name) => FILES.has(name)) ??
    names.map((name) => LOOSE_NAMES.get(looseName(name))).find((name) => name !== undefined);
  return name === undefined ? null : { name, url: FILES.get(name) + (/#.*$/s.exec(text)?.[0] ?? "") };
}

/** The address to use instead of the one the page gives. */
function realAddress(address) {
  // What `import logo from "./logo.svg"` gives in a React artifact.
  if (/^\s*<(\?xml|svg)\b/i.test(address)) return `data:image/svg+xml,${encodeURIComponent(address)}`;
  return findFile(address)?.url ?? address;
}

/** Downloads a file. Browsers give it the right name only if its address belongs to the page itself. */
async function save({ name, url }, as) {
  const response = await nativeFetch(url);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await response.blob());
  link.download = as || name.replace(/^.*\//, "");
  nativeClick.call(link);
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

// ---------- Requests ----------

window.fetch = function (input, init) {
  const file = findFile(input instanceof Request ? input.url : input);
  if (!file) return nativeFetch.apply(window, arguments);
  // It is there to be read, whatever else a request says than which part.
  const said = (name) => init?.[name] ?? input[name];
  const range = new Headers(said("headers")).get("range");
  const method = /^head$/i.test(said("method")) ? "HEAD" : "GET";
  return nativeFetch(file.url, { method, headers: range ? { range } : {}, signal: said("signal") });
};

const openRequest = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method, address, ...rest) {
  return openRequest.call(this, method, realAddress(address), ...rest);
};

for (const type of ["Worker", "Audio"]) {
  window[type] = new Proxy(window[type], {
    construct: (Native, [address, ...rest], target) =>
      Reflect.construct(Native, address === undefined ? [] : [realAddress(address), ...rest], target),
  });
}

const openWindow = window.open;
window.open = function (address, ...rest) {
  const file = address ? findFile(address) : null;
  if (!file) return openWindow.apply(window, arguments);
  // Browsers show nothing at such an address.
  if (!file.url.startsWith("data:")) return openWindow.call(window, file.url, ...rest);
  save(file);
  return null;
};

// ---------- Elements ----------

const LOADED_FROM = {
  HTMLImageElement: "src",
  HTMLScriptElement: "src",
  HTMLLinkElement: "href",
  HTMLMediaElement: "src",
  HTMLVideoElement: "poster",
  HTMLSourceElement: "src",
  HTMLTrackElement: "src",
  HTMLIFrameElement: "src",
  HTMLEmbedElement: "src",
  HTMLObjectElement: "data",
};
for (const [type, property] of Object.entries(LOADED_FROM)) {
  const native = Object.getOwnPropertyDescriptor(window[type].prototype, property);
  Object.defineProperty(window[type].prototype, property, {
    ...native,
    get() {
      const url = native.get.call(this);
      const name = url.startsWith("data:") && NAMES.get(url);
      return name ? new URL(name.split("/").map(encodeURIComponent).join("/"), FOLDER).href : url;
    },
    set(address) {
      native.set.call(this, realAddress(address));
    },
  });
}
Element.prototype.getAttribute = function (name) {
  const value = readAttribute.call(this, name);
  return (value?.startsWith("data:") && NAMES.get(value)) || value;
};

/** Browsers take a part of another picture, as in `<use href="icons.svg#home">`, only from the page's own addresses. */
const adopted = new Map();
function adopt(url) {
  if (!adopted.has(url)) adopted.set(url, nativeFetch(url).then((r) => r.blob()).then((blob) => URL.createObjectURL(blob)));
  return adopted.get(url);
}

const ADDRESS_ATTRIBUTES = ["src", "poster", "data", "href", "xlink:href"];
/** Corrects what scripts have added as HTML, where nothing above gets to see it. */
function correct(el) {
  for (const name of ADDRESS_ATTRIBUTES) {
    const address = readAttribute.call(el, name);
    if (!address || address.startsWith("#") || NAMES.has(address)) continue;
    const url = realAddress(address);
    // A link to a text file keeps its name, for a click to download it under.
    if (url === address || (el.matches("a, area") && url.startsWith("data:"))) continue;
    if (el.localName !== "use") el.setAttribute(name, url);
    else adopt(url.replace(/#.*$/s, "")).then((own) => el.setAttribute(name, own + address.replace(/^[^#]*/, "")), () => {});
  }
}
function correctStyle(el) {
  for (const property of ["backgroundImage", "maskImage"]) {
    const value = el.style?.[property];
    if (!value?.includes("url(")) continue;
    const next = value.replace(/url\("?([^")]+)"?\)/g, (match, address) => {
      const url = realAddress(address);
      return url === address ? match : `url("${url}")`;
    });
    if (next !== value) el.style[property] = next;
  }
}

const HAS_ADDRESS = `[src], [poster], [data], [href], use, [style*="url("]`;
function correctAll(root) {
  const elements = [...root.querySelectorAll(HAS_ADDRESS)];
  if (root.matches?.(HAS_ADDRESS)) elements.push(root);
  for (const el of elements) {
    correct(el);
    correctStyle(el);
  }
}
document.addEventListener("DOMContentLoaded", () => {
  correctAll(document);
  new MutationObserver((records) => {
    for (const { target, attributeName, addedNodes } of records) {
      if (attributeName === "style") correctStyle(target);
      else if (attributeName) correct(target);
      for (const node of addedNodes) if (node.nodeType === Node.ELEMENT_NODE) correctAll(node);
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "poster", "data", "href", "style"],
  });
});

// ---------- Links ----------

/** Returns a function that downloads the file a link points to, or undefined if a click on it shouldn't download anything. */
function downloadOf(link, address) {
  const file = findFile(address);
  if (!file || /\.html?$/i.test(file.name) || !(link.hasAttribute("download") || file.url.startsWith("data:"))) return;
  return () => save(file, link.download);
}

HTMLAnchorElement.prototype.click = function () {
  // Nobody else hears of a click on a link that isn't in the page.
  const file = this.isConnected ? null : findFile(readAttribute.call(this, "href") ?? "");
  if (!file) return nativeClick.call(this);
  const download = downloadOf(this, file.url);
  if (download) download();
  else openWindow.call(window, file.url);
};
// In the studio `frame.client.js` does this.
if (CFG.standalone) {
  window.addEventListener("click", (e) => {
    const link = e.composedPath().find((el) => el instanceof Element && el.matches("a, area"));
    const download = link && !e.defaultPrevented && downloadOf(link, readAttribute.call(link, "href") ?? "");
    if (!download) return;
    e.preventDefault();
    download();
  });
}
