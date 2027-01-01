/**
 * Inlined into an artifact's sandbox by `sandbox.ts`, before anything of the page itself runs.
 *
 * The sandbox keeps a page away from the studio, and with that from much of what a page has in a tab of its own:
 * storage, the clipboard, links, a place to return to. This gives those back, with the studio's help.
 */

const listen = window.addEventListener;
/** Before the page can say otherwise with a `<base>`, addresses are looked up from the studio's own. */
const STUDIO_ORIGIN = new URL(document.baseURI).origin;
if (STATE) CFG.theme = STATE.theme;

// The studio puts new versions in place of this page. Nobody can be asked then whether to leave.
listen.call(window, "beforeunload", (e) => e.stopImmediatePropagation(), true);
listen.call(window, "pagehide", (e) => e.persisted || postToHost({ type: "leaving" }));

/**
 * Calls `plan` for every event of a type after the page's own handlers, even if one of them stops propagation. If `plan`
 * returns a function, it runs instead of the browser's default action, unless the page calls `preventDefault()`. Use this
 * once per event type: it overrides methods of the event.
 */
function afterPage(type, plan) {
  const onStart = (e) => {
    const last = e.bubbles ? window : e.target;
    let isDecided = false;
    let action;
    const decide = () => {
      if (isDecided) return;
      isDecided = true;
      last.removeEventListener(type, onEnd);
      if (e.defaultPrevented) return;
      action = plan(e);
      if (!action) return;
      Event.prototype.preventDefault.call(e);
      // A handler may still call this after `stopPropagation()`.
      e.preventDefault = () => void (action = undefined);
    };
    const finish = () => {
      decide();
      const run = action;
      action = undefined;
      run?.();
    };
    // A handler can dispatch other events of this type in the meantime.
    const onEnd = (it) => it === e && finish();
    listen.call(last, type, onEnd);
    for (const name of ["stopPropagation", "stopImmediatePropagation"]) {
      e[name] = () => {
        Event.prototype[name].call(e);
        // For `link.click()` and `form.requestSubmit()`, the default action runs before any microtask.
        if (!e.isTrusted || type === "submit") decide();
        queueMicrotask(finish);
      };
    }
  };
  listen.call(window, type, onStart, true);
}

// ---------- Storage ----------

/** A stand-in for `localStorage` or `sessionStorage`, which a sandboxed page can't even look at. The studio keeps it. */
function makeStorage(area, saved) {
  const MAX_CHARS = 5 * 1024 * 1024;
  const items = new Map(saved);
  let size = 0;
  for (const [key, value] of items) size += key.length + value.length;

  let changes = null;
  const changed = (key, value) => {
    if (!changes) {
      changes = new Map();
      queueMicrotask(() => {
        postToHost({ type: "storage", area, changes: [...changes] });
        changes = null;
      });
    }
    changes.set(key, value);
  };

  const methods = {
    getItem: (key) => items.get(String(key)) ?? null,
    setItem(key, value) {
      [key, value] = [String(key), String(value)];
      const before = items.has(key) ? key.length + items.get(key).length : 0;
      const after = size - before + key.length + value.length;
      if (after > MAX_CHARS) throw new DOMException(`Storing '${key}' takes more than 5 MB.`, "QuotaExceededError");
      size = after;
      items.set(key, value);
      changed(key, value);
    },
    removeItem(key) {
      key = String(key);
      if (!items.has(key)) return;
      size -= key.length + items.get(key).length;
      items.delete(key);
      changed(key, null);
    },
    clear: () => [...items.keys()].forEach(methods.removeItem),
    key: (index) => [...items.keys()][index] ?? null,
  };
  return new Proxy(Object.create(Storage.prototype), {
    get(target, key) {
      if (key === "length") return items.size;
      if (Object.hasOwn(methods, key)) return methods[key];
      return items.has(key) ? items.get(key) : Reflect.get(target, key);
    },
    set(_target, key, value) {
      methods.setItem(key, value);
      return true;
    },
    deleteProperty(_target, key) {
      methods.removeItem(key);
      return true;
    },
    has: (target, key) => items.has(key) || Reflect.has(target, key),
    ownKeys: () => [...items.keys()],
    getOwnPropertyDescriptor: (_target, key) =>
      items.has(key) ? { value: items.get(key), writable: true, enumerable: true, configurable: true } : undefined,
  });
}

for (const [area, name] of [["local", "localStorage"], ["session", "sessionStorage"]]) {
  Object.defineProperty(window, name, { value: makeStorage(area, STATE?.[area]), configurable: true, enumerable: true });
}

const cookies = new Map();
Object.defineProperty(document, "cookie", {
  configurable: true,
  get: () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
  set(text) {
    const [pair, ...attributes] = String(text).split(";");
    const [name, ...value] = pair.split("=");
    const isExpired = attributes.some((attribute) => {
      const [key, limit = ""] = attribute.trim().toLowerCase().split("=");
      return key === "max-age" ? Number(limit) <= 0 : key === "expires" && Date.parse(limit) < Date.now();
    });
    if (isExpired) cookies.delete(name.trim());
    else cookies.set(name.trim(), value.join("=").trim());
  },
});

// ---------- What browsers keep from pages without https or an address ----------

/** Copies with the old command, which works everywhere but needs a click or a key press just before. */
function copyNow(formats) {
  const focused = document.activeElement;
  const selection = getSelection();
  const ranges = Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i));
  const area = document.createElement("textarea");
  area.setAttribute("data-atelier-ui", "1");
  area.readOnly = true;
  area.value = formats["text/plain"] || " ";
  area.style.cssText = "position:fixed;top:0;left:-9999px;font-size:16px";
  const onCopy = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    for (const [type, text] of Object.entries(formats)) e.clipboardData.setData(type, text);
  };
  // Outside an open dialog nothing can be selected.
  (focused?.closest?.("dialog") ?? document.body).append(area);
  listen.call(window, "copy", onCopy, true);
  try {
    area.focus({ preventScroll: true });
    area.select();
    return document.execCommand("copy");
  } finally {
    window.removeEventListener("copy", onCopy, true);
    area.remove();
    focused?.focus?.({ preventScroll: true });
    if (ranges.length > 0) {
      selection.removeAllRanges();
      ranges.forEach((range) => selection.addRange(range));
    }
  }
}

/** Reads a blob at once. While a page waits for it, Safari forgets the click that allows copying. */
function readNow(blob) {
  const url = URL.createObjectURL(blob);
  const request = new XMLHttpRequest();
  request.open("GET", url, false);
  request.send();
  URL.revokeObjectURL(url);
  return request.responseText;
}

const nativeClipboard = navigator.clipboard;
const refuse = (why) => {
  throw new DOMException(why, "NotAllowedError");
};
/** What our own `ClipboardItem`s were made with. */
const clipboardData = new WeakMap();
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: {
    async writeText(text) {
      if (copyNow({ "text/plain": String(text) })) return;
      if (!nativeClipboard) refuse("Copying needs a click or a key press just before.");
      await nativeClipboard.writeText(text);
    },
    async write(items) {
      const formats = {};
      let hasMore = false;
      for (const item of items) {
        for (const type of item.types) {
          if (!type.startsWith("text/")) {
            hasMore = true;
            continue;
          }
          let value = clipboardData.has(item) ? clipboardData.get(item)[type] : item.getType(type);
          if (value instanceof Promise) value = await value;
          formats[type] = value instanceof Blob ? readNow(value) : String(value);
        }
      }
      if (hasMore && nativeClipboard) return nativeClipboard.write(items);
      if (Object.keys(formats).length === 0) refuse("Browsers only copy images from pages opened over https.");
      if (!copyNow(formats)) refuse("Copying needs a click or a key press just before.");
    },
    readText: async () => (nativeClipboard ?? refuse("Browsers only let pages opened over https read the clipboard.")).readText(),
    read: async () => (nativeClipboard ?? refuse("Browsers only let pages opened over https read the clipboard.")).read(),
  },
});
window.ClipboardItem ??= class ClipboardItem {
  constructor(data) {
    clipboardData.set(this, data);
  }
  get types() {
    return Object.keys(clipboardData.get(this));
  }
  async getType(type) {
    const value = await clipboardData.get(this)[type];
    return value instanceof Blob ? value : new Blob([value], { type });
  }
};

crypto.randomUUID ??= () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
};

// A script can change only the hash of `about:srcdoc`. For any other URL, browsers throw an error.
for (const name of ["pushState", "replaceState"]) {
  const native = history[name];
  history[name] = (state, _title, url) => {
    // A bare `#part` would resolve against the studio's URL.
    const hash = /^(?:about:srcdoc)?(#.*)$/s.exec(url ?? "")?.[1];
    try {
      native.call(history, state, "", hash && `about:srcdoc${hash}`);
    } catch {
      native.call(history, state, "");
    }
  };
}

// ---------- Links and forms ----------

// Left to the browser, a link would be looked up next to the studio, and lead the frame away from this page.

// Early, for pages that look at it as soon as they run.
if (STATE?.hash) location.replace(`about:srcdoc${STATE.hash}`);

/** Goes to a part of the page. The studio adds a step to Back, which returns with `go_to`. */
function jumpTo(hash) {
  postToHost({ type: "jump", hash, place: currentPlace() });
  location.replace(`about:srcdoc${hash}`);
}

/** Not every device can reach every address of this Atelier, so what is in it opens at the one that is open here. */
function atThisAddress(address) {
  const text = String(address).trim();
  const own = CFG.addresses.find((it) => text.slice(0, it.length + 1).toLowerCase() === `${it}/`);
  const path = own ? text.slice(own.length) : "";
  return /^\/(?:[aps]|blob)\/./.test(path) ? STUDIO_ORIGIN + path : address;
}

const openTab = window.open;
window.open = (address, ...rest) => openTab.call(window, address && atThisAddress(address), ...rest);

const linkAt = (e) => e.composedPath().find((el) => el instanceof Element && el.matches("a, area"));
const addressOf = (link) => link?.getAttribute("href") ?? link?.getAttribute("xlink:href");
// Before the page or the browser does something with a link, which can be its menu or another tab.
for (const type of ["pointerdown", "click"]) {
  const correct = (e) => {
    const link = linkAt(e);
    const address = addressOf(link);
    if (address && atThisAddress(address) !== address) link.setAttribute("href", atThisAddress(address));
  };
  listen.call(window, type, correct, { capture: true, passive: true });
}

const isPlainClick = (e) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button);
const inThisFrame = (target) => /^(_self|_top|_parent)?$/i.test(target ?? "");

/** Where an address in this page leads. Null for what only the browser can open, such as `mailto:`. */
function destination(href) {
  let url;
  try {
    url = new URL(href, document.baseURI);
  } catch {
    return { missing: href };
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.origin !== STUDIO_ORIGIN) return { elsewhere: url.href };
  // Visitors find other artifacts at their public address, if they have one.
  if (!CFG.studioMode) url.pathname = url.pathname.replace(/^\/a\//, "/s/");
  if (/^\/([aps]\/[^/]+)?$/.test(url.pathname) && /^(\/|https?:)/i.test(href)) return { studio: url.href };
  if (/^(\/|https?:)/i.test(href)) return { elsewhere: url.href };
  // "Home", in a page that was written as one of several.
  const isThisPage = href.replace(/^\.\//, "").replace(/[?#].*$/s, "") === CFG.entryFile;
  return isThisPage ? { here: url.hash || "#" } : { missing: href };
}

afterPage("click", (e) => {
  const link = linkAt(e);
  const href = addressOf(link)?.trim();
  if (href === undefined) return;
  const download = downloadOf(link, href);
  if (download) return download;
  if (link.hasAttribute("download") || !inThisFrame(link.getAttribute("target"))) return;
  const to = href.startsWith("#") ? { here: href } : destination(href);
  if (!to) return;
  if (to.here) return () => jumpTo(to.here);
  if (to.missing !== undefined || (to.studio && isPlainClick(e))) {
    return () => postToHost(to.studio ? { type: "open", url: to.studio } : { type: "missing", href: to.missing });
  }
  if (to.studio) link.setAttribute("href", to.studio);
  // The browser opens it. It reads this attribute after all handlers are done.
  const before = link.getAttribute("target");
  link.setAttribute("target", "_blank");
  setTimeout(() => (before === null ? link.removeAttribute("target") : link.setAttribute("target", before)));
});

afterPage("submit", (e) => {
  const form = e.target;
  if (e.submitter?.getAttribute("formmethod") === "dialog" || form.getAttribute("method") === "dialog") return;
  if (!inThisFrame(e.submitter?.getAttribute("formtarget") ?? form.getAttribute("target"))) return;
  const to = destination(e.submitter?.getAttribute("formaction") ?? form.getAttribute("action") ?? "");
  if (!to?.elsewhere) return () => {};
  form.setAttribute("target", "_blank");
});

// Where nothing takes a file that is dropped, a browser opens it in place of the whole tab.
for (const type of ["dragover", "drop"]) {
  afterPage(type, (e) => {
    const isField = e.target.closest?.("input, [contenteditable]:not([contenteditable='false'])");
    if (isField || !e.dataTransfer?.types.includes("Files")) return;
    return () => {
      e.dataTransfer.dropEffect = "none";
    };
  });
}

// ---------- Keys ----------

/** What a key is called in shortcuts. On a Greek or Cyrillic keyboard, `key` is a letter of that alphabet. */
function keyName({ key, keyCode, altKey }) {
  const isOtherLetter = key > "\x7f" && keyCode >= 65 && keyCode <= 90 && !altKey;
  return String(isOtherLetter ? String.fromCharCode(keyCode) : key).toLowerCase();
}

let hasOwnKeys = false;
EventTarget.prototype.addEventListener = function (type, ...rest) {
  const target = this ?? window;
  if (/^key/.test(type) && [window, document, document.documentElement, document.body].includes(target)) hasOwnKeys = true;
  return listen.call(target, type, ...rest);
};
const answersKeys = () =>
  hasOwnKeys || [window, document, document.body].some((el) => el?.onkeydown || el?.onkeyup || el?.onkeypress);

const isMac = /^(Mac|iP)/.test(navigator.platform);
afterPage("keydown", (e) => {
  const key = keyName(e);
  const { metaKey, ctrlKey, shiftKey, altKey } = e;
  // Otherwise the browser prints the studio, and of this page only what its frame shows.
  if (key === "p" && (isMac ? metaKey : ctrlKey) && !altKey && !shiftKey) return () => window.print();

  // The studio's shortcuts go on working while this page has the keyboard, unless it has a use for the key itself.
  if (!CFG.studioMode || e.isComposing || e.repeat || altKey) return;
  const isTyping = e.target.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
  const isForStudio =
    metaKey || ctrlKey
      ? !shiftKey && (key === "k" || key === "s")
      : key === "escape"
        ? comments?.isAnnotating()
        : ["a", "c", "n", "r", "?"].includes(key) && !isTyping && !answersKeys();
  if (!isForStudio) return;
  return () => postToHost({ type: "key", key: key === "escape" ? e.key : key, metaKey, ctrlKey, shiftKey });
});

// ---------- Printing ----------

// Browsers tell a page that asks for the theme that paper is light.
let themeOnScreen = null;
listen.call(window, "beforeprint", () => {
  themeOnScreen ??= currentTheme;
  applyThemeClass("light");
});
listen.call(window, "afterprint", () => {
  applyThemeClass(themeOnScreen ?? currentTheme);
  themeOnScreen = null;
});

// ---------- Where somebody is in the page ----------

const wordsOf = (text) => text.replace(/\s+/g, " ").trim().slice(0, 80);
const isOnPage = (el) => el.getClientRects().length > 0;
const scrollInstantly = (el, options) => el.scrollTo({ ...options, behavior: "instant" });
/** Boxes that scroll by themselves and were scrolled. */
const boxes = new Set();

function movesWithPage(el) {
  for (; el; el = el.parentElement) if (/fixed|sticky/.test(getComputedStyle(el).position)) return false;
  return true;
}

/** How far below the studio's bar something is, whether that is over this page or above it. */
const topOf = (el) => el.getBoundingClientRect().top - inset.px;

/** Some texts near the top of the window, the best first. They find the same spot when the page has changed. */
function passagesNow() {
  const passages = new Map();
  for (let y = 60; y < 480 && passages.size < 4; y += 14) {
    for (const x of [0.5, 0.25, 0.75]) {
      const el = document.elementFromPoint(innerWidth * x, y + inset.px);
      if (!el || passages.has(el)) continue;
      const node = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && wordsOf(n.data).length > 3);
      if (node && movesWithPage(el)) passages.set(el, { text: wordsOf(node.data), top: Math.round(topOf(el)) });
    }
  }
  // A short text is more likely to be on the page twice.
  const isLong = ({ text }) => Number(text.length > 12);
  return [...passages.values()].sort((a, b) => isLong(b) - isLong(a));
}

/** The first of these passages that is still on the page. Of several with the same text it is the closest one. */
function findPassage(passages) {
  const firstWords = passages.map(({ text }) => text.split(" ")[0]);
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { data, parentElement: el } = walker.currentNode;
    const i = passages.findIndex(({ text }, i) => data.includes(firstWords[i]) && wordsOf(data) === text);
    if (i < 0 || !isOnPage(el)) continue;
    const { top } = passages[i];
    const gap = Math.abs(topOf(el) - top);
    if (!found[i] || gap < found[i].gap) found[i] = { el, top, gap };
  }
  return found.find(Boolean) ?? null;
}

function scrollerOf(el) {
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return document.scrollingElement;
}

function currentPlace() {
  const scrolled = [...boxes].filter((box) => box.isConnected && (box.scrollTop > 0 || box.scrollLeft > 0));
  return {
    hash: location.hash,
    x: Math.round(scrollX),
    y: Math.round(scrollY),
    boxes: scrolled.slice(-12).map((box) => [buildSelector(box), Math.round(box.scrollTop), Math.round(box.scrollLeft)]),
    passages: scrollY > 0 || scrolled.length > 0 ? passagesNow() : [],
  };
}

/** The passage of the place being returned to, as found on the page. */
let passage = null;
/** Puts the page where it was. Returns whether it is long enough for that already. */
function goToPlace(place) {
  const page = document.scrollingElement;
  scrollInstantly(page, { left: place.x, top: place.y });
  let isThere = page.scrollTop >= place.y - 2;
  for (const [path, top, left] of place.boxes) {
    const box = document.querySelector(path);
    if (box) scrollInstantly(box, { top, left });
    if (!box || box.scrollTop < top - 2) isThere = false;
  }
  if (place.passages.length === 0) return isThere;
  if (!passage || !isOnPage(passage.el)) passage = findPassage(place.passages);
  if (!passage) return isThere;
  const by = topOf(passage.el) - passage.top;
  const scroller = scrollerOf(passage.el);
  if (Math.abs(by) > 1) scrollInstantly(scroller, { top: scroller.scrollTop + by });
  return true;
}

/** The place somebody has scrolled to. */
let ownPlace = STATE?.place ?? null;
function savePlace() {
  ownPlace = currentPlace();
  postToHost({ type: "place", place: ownPlace });
}

let stopReturning = () => {};
/** Goes to a place, and holds it while the page is still being built, or until somebody moves. */
function returnTo(place, onArrival) {
  stopReturning();
  clearTimeout(widthTimer);
  widthTimer = 0;
  ownPlace = place;
  const inputs = ["wheel", "touchstart", "pointerdown", "keydown"];
  let timer = 0;
  // It may never get long enough. Then this is as close as it comes.
  let deadline = performance.now() + 5000;
  let hasArrived = false;
  const arrive = () => {
    if (hasArrived) return;
    hasArrived = true;
    onArrival();
  };
  const stop = () => {
    clearTimeout(timer);
    clearTimeout(patience);
    inputs.forEach((type) => window.removeEventListener(type, stop, true));
    stopReturning = () => {};
    isReturning = false;
    savePlace();
    arrive();
  };
  const step = () => {
    if (goToPlace(place) && !hasArrived) {
      deadline = performance.now() + 1200;
      arrive();
    }
    if (performance.now() > deadline) stop();
    else timer = setTimeout(step, 60);
  };
  const patience = setTimeout(arrive, 1500);
  inputs.forEach((type) => listen.call(window, type, stop, { capture: true, passive: true }));
  stopReturning = stop;
  isReturning = true;
  passage = null;
  step();
}

/** The way back from a jump. */
function goTo({ hash, place }) {
  if (location.hash !== hash || !place) location.replace(`about:srcdoc${hash || "#"}`);
  if (!place) return settle();
  for (const box of boxes) scrollInstantly(box, { top: 0, left: 0 });
  returnTo(place, settle);
}

/** Whether the page is being scrolled by this script, and not by somebody. */
let isReturning = false;
let placeTimer = 0;
function onMove(e) {
  if (e.target instanceof Element && e.target !== document.scrollingElement) boxes.add(e.target);
  placeTimer ||= setTimeout(() => {
    placeTimer = 0;
    if (!isReturning) savePlace();
  }, 150);
}
listen.call(document, "scroll", onMove, { capture: true, passive: true });
listen.call(window, "hashchange", onMove);

// In another width text wraps differently, which moves everything below it.
let width = innerWidth;
let widthTimer = 0;
listen.call(window, "resize", () => {
  const isSame = innerWidth === width;
  width = innerWidth;
  if (isSame || !ownPlace?.passages.length || (isReturning && !widthTimer)) return;
  if (!widthTimer) passage = null;
  isReturning = true;
  // The page may have something to do first.
  requestAnimationFrame(() => widthTimer && goToPlace(ownPlace));
  clearTimeout(widthTimer);
  widthTimer = setTimeout(() => {
    widthTimer = 0;
    isReturning = false;
    savePlace();
  }, 300);
});

// ---------- The studio's bar ----------

const BAR_PX = 40;
/** How much room this page leaves at its top for the bar, and the padding it has there itself. */
const inset = { px: 0, own: "" };
/** What `inset` is about to be, and how high the window was when that was announced. */
let nextInset = null;

function applyInset(px) {
  nextInset = null;
  const { body, documentElement: root } = document;
  if (!body || px === inset.px) return;
  // Otherwise the browser scrolls along to make up for it, and the studio moves the frame by as much.
  root.style.overflowAnchor = "none";
  setTimeout(() => (root.style.overflowAnchor = ""), 200);
  if (inset.px === 0) inset.own = body.style.paddingTop;
  body.style.paddingTop = inset.own;
  if (px > 0) body.style.paddingTop = `${parseFloat(getComputedStyle(body).paddingTop) + px}px`;
  root.style.scrollPaddingTop = px > 0 ? `${px}px` : "";
  inset.px = px;
}

/** The studio resizes the frame in the same moment. Doing both at once keeps everything where it is on screen. */
function prepareInset(px) {
  nextInset = { px, height: innerHeight };
  postToHost({ type: "inset_ready", topPx: px });
  setTimeout(() => nextInset && applyInset(nextInset.px), 300);
}
listen.call(window, "resize", () => nextInset && nextInset.height !== innerHeight && applyInset(nextInset.px), true);

/** Whether something of the page is where the studio has a bar: at the top, and on a phone also at the bottom. */
function hasOwnBar() {
  const elements = document.body.getElementsByTagName("*");
  if (elements.length > 6000) return true;
  const isPhone = innerWidth < 520;
  for (const el of elements) {
    const { position, visibility, zIndex, top, bottom } = getComputedStyle(el);
    if (position === "static" || position === "relative" || visibility === "hidden" || Number(zIndex) < 0) continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || el.closest("[data-atelier-ui]")) continue;
    if (position === "sticky") {
      if (parseFloat(top) < BAR_PX || (isPhone && parseFloat(bottom) < BAR_PX)) return true;
    } else if (position === "fixed") {
      if (box.top < BAR_PX || (isPhone && box.bottom > innerHeight - BAR_PX)) return true;
    } else if ((el.offsetParent === document.body || el.offsetParent === null) && box.top + scrollY < BAR_PX) {
      // The window itself is what it is placed in, so the padding doesn't move it.
      return true;
    }
  }
  return false;
}

/** The bar floats over a page and slides away only where people really scroll and it can't cover anything for good. */
function canFloatBar() {
  const { body, documentElement: root } = document;
  const overflow = getComputedStyle(root).overflowY;
  const clips = overflow === "visible" ? getComputedStyle(body).overflowY : overflow;
  if (clips === "hidden" || clips === "clip") return false;
  // The same number whether it floats or not, or the bar would go back and forth.
  const windowHeight = innerHeight + BAR_PX - inset.px;
  return document.scrollingElement.scrollHeight - inset.px - windowHeight > 240 && !hasOwnBar();
}

let shapeTimer = 0;
let lastShape = null;
function checkShape() {
  clearTimeout(shapeTimer);
  shapeTimer = setTimeout(() => {
    const floatsBar = canFloatBar();
    // Letting it float starts at the top only, where nothing is being read yet.
    if (floatsBar === lastShape || (floatsBar && scrollY > 0)) return;
    lastShape = floatsBar;
    postToHost({ type: "shape", floatsBar });
  }, 400);
}

let isAtTopEdge = false;
listen.call(
  window,
  "pointermove",
  (e) => {
    const was = isAtTopEdge;
    isAtTopEdge = e.pointerType === "mouse" && e.clientY <= 14;
    if (isAtTopEdge && !was) postToHost({ type: "top_edge" });
  },
  { capture: true, passive: true }
);

// ---------- Ready ----------

const isBlank = () => !document.body.innerText.trim() && !document.body.querySelector("canvas, svg, img, video, input, button");
/** Tells the studio once this page looks as it should. Shown before it is painted, it would flash. */
function settle() {
  const started = performance.now();
  const check = () => {
    // Safari doesn't say.
    const isPainted = performance.getEntriesByType("paint").length > 0 || performance.now() - started > 300;
    if (isPainted) postToHost({ type: "settled" });
    else setTimeout(check, 20);
  };
  requestAnimationFrame(() => setTimeout(check, 100));
}

listen.call(document, "DOMContentLoaded", () => {
  applyInset(STATE?.insetPx ?? 0);
  const started = performance.now();
  // A page that scripts still have to fill gets a moment, so that a new version doesn't show up empty.
  const waitForContent = () => {
    if (isBlank() && performance.now() - started < 2000) setTimeout(waitForContent, 50);
    else settle();
  };
  if (STATE?.place) returnTo(STATE.place, settle);
  else waitForContent();

  checkShape();
  listen.call(window, "load", checkShape);
  listen.call(window, "resize", checkShape);
  listen.call(window, "scroll", () => scrollY <= 0 && checkShape(), { passive: true });
  new ResizeObserver(checkShape).observe(document.body);
});
