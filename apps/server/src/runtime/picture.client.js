/**
 * Inlined into an artifact's sandbox by `sandbox.ts` when the library has no picture of that version yet.
 *
 * A page cannot screenshot itself, so this copies what is on screen into a self-contained SVG (styles, fonts and
 * images embedded) and draws that at card size. The page is only read: nothing it can see is changed.
 */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How many of its downloads a page keeps a list of. Browsers stop at 250 unless told otherwise. */
const MAX_LISTED = 2000;

/** Remembers what each WebGL canvas drew last, because a browser clears the original once it is on screen. */
function keepFrames() {
  const kept = new WeakMap();
  const queued = new Set();
  const started = performance.now();
  let spent = 0;
  let on = true;

  const keep = (canvas) => {
    queued.delete(canvas);
    const now = performance.now();
    // Never more than a tenth of the page's time, however slow this device is at copying.
    if (!on || !canvas.width || !canvas.height || spent > 20 + (now - started) / 10) return;
    const width = Math.min(canvas.width, 1600);
    const height = Math.max(1, Math.round((width * canvas.height) / canvas.width));
    let copy = kept.get(canvas);
    if (!copy || copy.width !== width || copy.height !== height) {
      copy = document.createElement("canvas");
      copy.width = width;
      copy.height = height;
      copy.getContext("2d").globalCompositeOperation = "copy";
      kept.set(canvas, copy);
    }
    copy.getContext("2d").drawImage(canvas, 0, 0, width, height);
    spent += performance.now() - now;
  };

  const calls = "clear drawArrays drawElements drawArraysInstanced drawElementsInstanced drawRangeElements blitFramebuffer";
  const undo = [];
  for (const Context of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    for (const name of Context ? calls.split(" ") : []) {
      const native = Context.prototype[name];
      if (!native) continue;
      const watched = function () {
        native.apply(this, arguments);
        const { canvas } = this;
        if (!on || queued.has(canvas) || !(canvas instanceof HTMLCanvasElement)) return;
        // Often only a texture for another canvas; once is enough unless it is put on the page.
        if (!canvas.isConnected && kept.has(canvas)) return;
        queued.add(canvas);
        // Runs after the page has finished this frame, and before the browser shows and clears it.
        queueMicrotask(() => keep(canvas));
      };
      Context.prototype[name] = watched;
      undo.push(() => Context.prototype[name] === watched && (Context.prototype[name] = native));
    }
  }
  return {
    of: (canvas) => kept.get(canvas),
    stop() {
      on = false;
      undo.forEach((restore) => restore());
    },
  };
}

/**
 * Waits until the page has loaded, is on screen, has stopped changing, and is not being used.
 * @returns {Promise<boolean>} false when it was still changing after ten seconds
 */
async function whenSettled() {
  const once = (target, type) => new Promise((resolve) => target.addEventListener(type, resolve, { once: true }));
  let lastInput = 0;
  const touched = () => (lastInput = performance.now());
  const inputs = ["pointerdown", "keydown", "wheel", "touchmove", "scroll"];
  inputs.forEach((type) => addEventListener(type, touched, { capture: true, passive: true }));

  if (document.readyState !== "complete") await Promise.race([once(window, "load"), pause(15000)]);
  await pause(2000);
  const isMoving = ({ playState, effect }) =>
    playState === "running" && Number.isFinite(effect?.getComputedTiming().endTime);
  const isBusy = () => {
    const now = performance.now();
    return (
      now - lastInput < 1200 ||
      document.fonts?.status === "loading" ||
      [...document.images].some((img) => !img.complete && img.loading !== "lazy") ||
      performance.getEntriesByType("resource").some((entry) => entry.responseEnd > now - 700) ||
      // A fade or an entrance. Endless animations are part of the page.
      Boolean(document.getAnimations?.().some(isMoving))
    );
  };
  let isSettled = false;
  for (const deadline = performance.now() + 8000; !isSettled && performance.now() < deadline; ) {
    const asked = performance.now();
    await pause(250);
    // Much later than asked: the page is still working something out.
    isSettled = performance.now() - asked < 500 && !isBusy();
  }
  while (document.visibilityState !== "visible") await once(document, "visibilitychange");
  inputs.forEach((type) => removeEventListener(type, touched, { capture: true }));
  return isSettled;
}

const isSeen = (el) => {
  const { left, top, right, bottom } = el.getBoundingClientRect();
  const isInWindow = right > Math.max(left, 0) && bottom > Math.max(top, 0) && left < innerWidth && top < innerHeight;
  return isInWindow && el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
};

/**
 * Takes a picture of this page and hands it to `send`. With `isWideOnly`, a phone-sized window sends nothing.
 *
 * Nothing says for certain that a page has finished loading. When in doubt the picture is only a draft: the page is
 * looked at again a few times, each time after a longer wait, and so it is on the next visit.
 */
async function sendPicture(send, isWideOnly) {
  const frames = keepFrames();
  performance.setResourceTimingBufferSize?.(MAX_LISTED);
  const started = performance.now();
  let isUsed = false;
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => (isUsed = true), { capture: true, once: true });
  // Whether a picture was sent of the page as it opens, rather than of it loading.
  let hasOpening = false;
  for (let wait = 4000, isLast = false; !isLast; wait *= 2) {
    const isSettled = await whenSettled();
    if (isWideOnly && window.innerWidth < 720) break;
    isLast = performance.now() - started > 30000;
    const { picture, loader, isBlank, isSparse } = (await takePicture(frames).catch(() => null)) ?? {};
    // What somebody has made of the page by now does not replace how it opened.
    if (hasOpening && isUsed) break;
    // The library is better off with an older picture, or none, than with a loading screen.
    const isLoadingScreen = loader && isSparse;
    if (picture && (!isLoadingScreen || isLast)) {
      const isOpening = isSettled && !loader && !isBlank;
      const isDraft = !isOpening || (isSparse && !isLast);
      send({ ...picture, isDraft });
      if (!isDraft) break;
      hasOpening ||= isOpening;
    }
    // Look again after a while, or as soon as the loading indicator is gone.
    const end = performance.now() + wait;
    while (!isLast && performance.now() < end && (!loader || isSeen(loader))) await pause(250);
  }
  frames.stop();
}

/**
 * Besides the picture, says what makes it doubtful: a visible loading indicator, a large canvas without a drawing, or
 * little to see at all.
 * @returns {Promise<{ picture: { bytes: ArrayBuffer, mimeType: string, viewportWidth: number }, loader: Element | null,
 *   isBlank: boolean, isSparse: boolean } | null>} null when there is nothing to show
 */
async function takePicture(frames) {
  const OUT_W = 960;
  const OUT_H = 600;
  const RATIO = OUT_W / OUT_H;
  const MAX_ELEMENTS = 20000;
  /** Off-screen siblings that stay in the copy, for `:nth-child` and the like. */
  const MAX_HIDDEN_SIBLINGS = 200;
  const XHTML = "http://www.w3.org/1999/xhtml";
  const SVG = "http://www.w3.org/2000/svg";
  const XLINK = "http://www.w3.org/1999/xlink";

  const root = document.documentElement;
  const body = document.body;
  const { theme } = root.dataset;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!body || vw < 200 || vh < 150) return null;

  // Elements imported into an inert document load nothing and run no custom element code.
  const inert = document.implementation.createHTMLDocument("");
  const absolute = (url, base) => {
    try {
      return new URL(url, base || document.baseURI).href;
    } catch {
      return "";
    }
  };
  // Characters XML forbids would make the whole picture fail to parse.
  const clean = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
  const visibleArea = (r) =>
    Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));

  // A large page is read in small steps, so it keeps responding.
  let stepStart = performance.now();
  const stepIsOver = () => performance.now() - stepStart > 10;
  const breathe = async () => {
    await pause(0);
    stepStart = performance.now();
  };

  // ---------- Which part of the page to show ----------

  const scrolls = Math.max(root.scrollHeight, body.scrollHeight) > vh + 4;
  /** A game or scene that fills the window: script chose its size, so it cannot be laid out any taller. */
  const isStage =
    !scrolls &&
    [...document.querySelectorAll("canvas, video")].some((el) => visibleArea(el.getBoundingClientRect()) > vw * vh * 0.5);
  const isTall = vw / vh <= RATIO;
  const layoutH = isTall || isStage ? vh : Math.round(vw / RATIO);
  const crop = isTall ? { w: vw, h: vw / RATIO } : isStage ? { w: vh * RATIO, h: vh } : { w: vw, h: layoutH };
  crop.x = (vw - crop.w) / 2;
  crop.y = isStage ? (vh - crop.h) / 2 : 0;

  // ---------- Light or dark ----------

  const rootStyle = getComputedStyle(root);
  const prefersDark = matchMedia("(prefers-color-scheme: dark)").matches;
  const declared = rootStyle.colorScheme === "normal" ? "" : rootStyle.colorScheme;
  const schemes = declared || document.querySelector('meta[name="color-scheme" i]')?.content || "";
  const isDark = /dark/i.test(schemes) && (prefersDark || !/light/i.test(schemes));

  // ---------- Images as data URLs ----------

  const readAsDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  const toBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  /** Draws something no larger than needed. */
  const draw = (source, width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  };
  const isOpaque = (canvas) => {
    const { data } = draw(canvas, 24, 24).getContext("2d").getImageData(0, 0, 24, 24);
    for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return false;
    return true;
  };
  // Safari cannot write WebP, and answers with a PNG.
  const canWebp = (await toBlob(draw(document.createElement("canvas"), 1, 1), "image/webp"))?.type === "image/webp";
  const encode = async (canvas) => {
    const type = canWebp ? "image/webp" : isOpaque(canvas) ? "image/jpeg" : "image/png";
    const blob = await toBlob(canvas, type, 0.86);
    return blob ? readAsDataUrl(blob) : "";
  };

  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      // Without this, a picture from a server would make the canvas unreadable.
      if (/^(https?:|\/)/i.test(src)) img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("image unavailable"));
      setTimeout(() => reject(new Error("image too slow")), 6000);
      img.src = src;
    });

  // A page can show a hundred photos: a few at a time, decoded away from the page's own thread.
  let loading = 0;
  const waiting = [];
  const inTurn = async (task) => {
    if (loading >= 4) await new Promise((resolve) => waiting.push(resolve));
    loading++;
    try {
      return await task();
    } finally {
      loading--;
      waiting.shift()?.();
    }
  };

  const embedded = new Map();
  /** `box` is the size an image is shown at; its copy is no larger than that. */
  const imageData = (src, box) => {
    const key = `${box ? Math.round(box.width) : ""}|${src}`;
    if (!embedded.has(key)) {
      const load = async () => {
        if (src.startsWith("data:") && src.length < 40000) return src;
        const img = await loadImage(src);
        await img.decode().catch(() => {});
        const width = img.naturalWidth || 300;
        const height = img.naturalHeight || 150;
        const fit = box ? Math.max(box.width / width, box.height / height) : 1600 / width;
        const isVector = /^data:image\/svg|\.svg(?:[?#]|$)/i.test(src);
        const scale = isVector && box ? fit : Math.min(1, fit);
        return encode(draw(img, width * scale, height * scale));
      };
      embedded.set(key, inTurn(load).catch(() => ""));
    }
    return embedded.get(key);
  };

  const fetched = performance.getEntriesByType("resource").map((entry) => entry.name);
  /** A stylesheet can name many images this page never needed. */
  const isUsed = (url) => fetched.length >= MAX_LISTED || !/^https?:/i.test(url) || fetched.includes(url.replace(/#.*$/, ""));

  /** Replaces every `url(...)` in CSS with its data, or with nothing when it cannot be read. */
  const embedUrls = async (css, base) => {
    const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/g;
    const found = new Map();
    for (const m of css.matchAll(pattern)) {
      const raw = (m[1] ?? m[2] ?? m[3] ?? "").trim();
      if (raw && !raw.startsWith("data:") && !raw.startsWith("#")) found.set(raw, "data:,");
    }
    await Promise.all(
      [...found.keys()].map(async (raw) => {
        const url = raw.startsWith("blob:") ? raw : absolute(raw, base);
        if (url && isUsed(url)) found.set(raw, (await imageData(url)) || "data:,");
      })
    );
    return css.replace(pattern, (match, a, b, c) => {
      const data = found.get((a ?? b ?? c ?? "").trim());
      return data ? `url("${data}")` : match;
    });
  };

  // ---------- What is on screen ----------

  const isUi = (el) => el.hasAttribute("data-atelier-ui");
  /** The nodes an element shows: its shadow tree if it has one, and in a slot whatever was put there. */
  const contentOf = (el) => {
    if (el.shadowRoot) return [...el.shadowRoot.childNodes];
    const assigned = el.localName === "slot" && el.assignedNodes ? el.assignedNodes() : [];
    return assigned.length > 0 ? assigned : [...el.childNodes];
  };
  const containerOf = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode().host ?? null;

  const { scrollX, scrollY } = window;
  const isInPicture = (r) => {
    if (r.width === 0 && r.height === 0) return false;
    const isWithin = (dx, dy) => r.right + dx > 0 && r.left + dx < vw && r.bottom + dy > 0 && r.top + dy < layoutH;
    // The picture shows the top of the page; fixed elements stay where they are on screen.
    return isWithin(0, 0) || isWithin(scrollX, scrollY);
  };

  const shown = new Set();
  let elementsLeft = MAX_ELEMENTS;
  const findShown = async (scope) => {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (el) => (el.ownerSVGElement || isUi(el) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let el = walker.nextNode(); el && elementsLeft-- > 0; el = walker.nextNode()) {
      if (stepIsOver()) await breathe();
      if (el.shadowRoot) await findShown(el.shadowRoot);
      if (shown.has(el) || !isInPicture(el.getBoundingClientRect())) continue;
      for (let p = el; p && !shown.has(p); p = containerOf(p)) shown.add(p);
    }
  };
  await findShown(body);
  if (shown.size === 0) return null;

  // ---------- Loading indicators ----------

  const hasLoaderName = (el) => {
    const names = `${el.id} ${el.getAttribute("class") ?? ""}`.replace(/([a-z])(?=[A-Z])/g, "$1 ").toLowerCase();
    const words = names.split(/[^a-z]+/);
    return words.some((word, i) => /^(?:pre)?load(?!ed|s$)|^spinner$/.test(word) && words[i - 1] !== "lazy");
  };
  let loader = null;
  /** "Preparing the scene…": on a page with little else, that is what it is doing. */
  let ellipsis = null;
  for (const el of shown) {
    if (stepIsOver()) await breathe();
    const text = el.childElementCount === 0 && el.textContent.length < 80 ? el.textContent.trim() : "";
    const isLoader =
      hasLoaderName(el) || el.getAttribute("aria-busy") === "true" || /^loading(?:.*(?:…|\.{3}|%))?$/i.test(text);
    const isWaiting = /(?:…|\.{3})$/.test(text);
    if ((!isLoader && !isWaiting) || el.closest("a, button, label, select, textarea") || !isSeen(el)) continue;
    if (isLoader) loader ??= el;
    else ellipsis ??= el;
  }

  const isPlain = (canvas) => {
    const { data } = draw(canvas, 16, 16).getContext("2d").getImageData(0, 0, 16, 16);
    return data.every((value, i) => Math.abs(value - data[i % 4]) < 4);
  };
  let isBlank = false;
  /** @type {Map<Element, Promise<string>>} */
  const stills = new Map();
  for (const el of shown) {
    const isVideo = el.localName === "video";
    if (el.localName !== "canvas" && !(isVideo && el.readyState >= 2)) continue;
    if (stepIsOver()) await breathe();
    const box = el.getBoundingClientRect();
    try {
      const source = (!isVideo && frames.of(el)) || el;
      const width = isVideo ? el.videoWidth : source.width;
      const height = isVideo ? el.videoHeight : source.height;
      if (!width || !height) continue;
      const scale = Math.min(1, Math.max(box.width, 1) / width);
      const still = draw(source, width * scale, height * scale);
      // One that lets clicks through is there for effects, such as confetti.
      const isMain = visibleArea(box) > vw * vh * 0.2 && getComputedStyle(el).pointerEvents !== "none";
      if (isMain && isPlain(still)) isBlank = true;
      stills.set(el, encode(still).catch(() => ""));
    } catch {
      // Drawn from another site's images: the browser lets nobody read it.
    }
  }

  // ---------- Copy of the visible elements ----------

  /** Live element -> its copy. */
  const copies = new Map();
  /** Shadow root -> its number. A copy is one flat document, so its rules are limited by number instead. */
  const trees = new Map();
  /** Copied elements whose content still has to be copied. */
  const unfilled = [];
  /** Copies whose inline style names images. */
  const withImages = [];
  const pending = [];
  const setStyle = (copy, styles) => {
    for (const [name, value] of Object.entries(styles)) copy.style.setProperty(name, value, "important");
  };

  const importElement = (el) => {
    const copy = inert.importNode(el, false);
    for (const { name, value } of [...copy.attributes]) {
      const isValid = /^[A-Za-z_][\w.-]*$/.test(name) || name === "xlink:href" || name === "xml:space";
      if (!isValid || /^on/i.test(name) || value.length > 200000) copy.removeAttribute(name);
      else if (clean(value) !== value) copy.setAttribute(name, clean(value));
    }
    if (/url\(/.test(copy.getAttribute("style") ?? "")) withImages.push(copy);
    copies.set(el, copy);
    return copy;
  };

  const copySvg = (el) => {
    const copy = importElement(el);
    if (el.localName === "image" || el.localName === "feImage") {
      const href = el.getAttribute("href") ?? el.getAttributeNS(XLINK, "href") ?? "";
      copy.removeAttributeNS(XLINK, "href");
      const box = el.localName === "image" ? el.getBoundingClientRect() : undefined;
      pending.push(imageData(/^(data|blob):/.test(href) ? href : absolute(href), box).then((data) => copy.setAttribute("href", data)));
    }
    if (el.localName !== "script") unfilled.push({ el, copy, isWhole: true });
    return copy;
  };

  /** Keeps the room of something outside the picture, without its content. */
  const placeholder = (el, copy, style) => {
    if (style.display === "none") {
      setStyle(copy, { display: "none" });
      return copy;
    }
    const { width, height } = el.getBoundingClientRect();
    setStyle(copy, {
      "box-sizing": "border-box",
      width: `${width}px`,
      height: `${height}px`,
      "min-width": "0",
      "min-height": "0",
      "flex-shrink": "0",
      visibility: "hidden",
      background: "none",
    });
    return copy;
  };

  const EMPTY = new Set("script style template noscript link meta title base audio source track".split(" "));
  const FRAMES = new Set("iframe object embed".split(" "));
  const NAME = /^[a-z][\w.-]*$/i;

  const copyHtml = (el, isWhole) => {
    const tag = el.localName;
    // An empty element of the same name keeps `:nth-child` and sibling selectors matching.
    if (EMPTY.has(tag) || !NAME.test(tag)) return inert.createElementNS(XHTML, NAME.test(tag) ? tag : "span");
    const style = getComputedStyle(el);
    if (FRAMES.has(tag)) {
      // Another page: it cannot be read, and an <iframe> in a picture takes no room.
      const copy = inert.createElementNS(XHTML, "span");
      let css = "";
      for (const name of style) css += `${name}:${style.getPropertyValue(name)}!important;`;
      copy.setAttribute("style", css);
      if (style.display === "inline") setStyle(copy, { display: "inline-block" });
      if (css.includes("url(")) withImages.push(copy);
      return copy;
    }
    const copy = importElement(el);
    const isFlowing = /^(inline|contents|table-|ruby)/.test(style.display);
    if (!isWhole && !shown.has(el) && !isFlowing) return placeholder(el, copy, style);

    const box = el.getBoundingClientRect();
    const fixSize = () => setStyle(copy, { width: style.width, height: style.height });
    if (tag === "img") {
      for (const name of ["src", "srcset", "sizes", "loading", "alt", "crossorigin"]) copy.removeAttribute(name);
      fixSize();
      const src = el.currentSrc || el.src;
      if (src && el.naturalWidth > 0) pending.push(imageData(src, box).then((data) => data && copy.setAttribute("src", data)));
      return copy;
    }
    if (tag === "canvas" || tag === "video") {
      for (const name of ["src", "poster", "controls", "autoplay"]) copy.removeAttribute(name);
      fixSize();
      // Where scripts cannot run, a <canvas> is an ordinary element: show its drawing as the background.
      if (style.display === "inline") setStyle(copy, { display: "inline-block" });
      const isVideo = tag === "video";
      const size = !isVideo ? "100% 100%" : style.objectFit === "cover" ? "cover" : "contain";
      const still = stills.get(el) ?? (isVideo && el.poster ? imageData(el.poster, box) : Promise.resolve(""));
      pending.push(
        still.then((data) => data && setStyle(copy, { background: `url("${data}") ${style.objectPosition || "center"} / ${size} no-repeat` }))
      );
      return copy;
    }
    if (tag === "textarea") {
      copy.textContent = clean(el.value);
      return copy;
    }
    if (tag === "input") {
      if (/^(checkbox|radio)$/.test(el.type)) copy.toggleAttribute("checked", el.checked);
      else if (el.type !== "file") copy.setAttribute("value", clean(el.value));
    } else if (tag === "option") {
      copy.toggleAttribute("selected", el.selected);
    } else if (tag === "select") {
      fixSize();
    } else if (tag === "td" || tag === "th") {
      setStyle(copy, { "box-sizing": "border-box", width: `${box.width}px` });
    } else if (tag === "a" && copy.hasAttribute("href")) {
      copy.setAttribute("href", "#");
    }
    // Dialogs and popovers opened by script are in a layer of the browser's own, which a copy does not have.
    const isOpen = (selector) => {
      try {
        return el.matches(selector);
      } catch {
        return false;
      }
    };
    if (isOpen(":modal") || isOpen(":popover-open")) {
      copy.removeAttribute("popover");
      const shade = isOpen(":modal") && getComputedStyle(el, "::backdrop").backgroundColor;
      setStyle(copy, {
        display: style.display,
        position: "fixed",
        inset: `${box.top}px auto auto ${box.left}px`,
        margin: "0",
        width: style.width,
        height: style.height,
        "z-index": "2147483647",
        ...(shade ? { outline: `9999px solid ${shade}` } : {}),
      });
    }
    if (el.shadowRoot) {
      trees.set(el.shadowRoot, trees.size + 1);
      copy.setAttribute("data-atelier-host", String(trees.size));
    }
    // The options of a closed list have no size of their own.
    unfilled.push({ el, copy, isWhole: isWhole || tag === "select" });
    return copy;
  };

  const copyElement = (el, isWhole) => {
    const copy = el.namespaceURI === SVG ? copySvg(el) : copyHtml(el, isWhole);
    const tree = trees.get(el.getRootNode());
    if (tree) copy.setAttribute("data-atelier-tree", String(tree));
    return copy;
  };

  const fill = ({ el, copy, isWhole }) => {
    const nodes = contentOf(el);
    const style = getComputedStyle(el);
    const isShown = (node) => isWhole || shown.has(node);
    // Dropping what comes after the last visible child moves nothing, unless the parent spreads its children out.
    const isStacked = /^(block|flow-root|list-item)$/.test(style.display) && style.columnCount === "auto" && style.columnWidth === "auto";
    const last = isStacked ? nodes.findLastIndex(isShown) : nodes.length;
    const shift = el !== body && (el.scrollLeft || el.scrollTop) ? `${-el.scrollLeft}px ${-el.scrollTop}px` : null;
    nodes.forEach((node, i) => {
      if (node.nodeType === 3) copy.append(inert.createTextNode(clean(node.data)));
      if (node.nodeType !== 1 || isUi(node) || i > last + MAX_HIDDEN_SIBLINGS) return;
      // An off-screen drawing is dropped only when no other drawing can be using its shapes.
      const isSpareSvg = node.namespaceURI === SVG && !isShown(node) && !node.querySelector("symbol, defs, [id]");
      const child = isSpareSvg
        ? placeholder(node, inert.createElementNS(SVG, "svg"), getComputedStyle(node))
        : copyElement(node, isWhole);
      if (shift && child.style) setStyle(child, { translate: shift });
      copy.append(child);
    });
  };

  const bodyCopy = copyElement(body, false);
  while (unfilled.length > 0) {
    fill(unfilled.pop());
    if (stepIsOver()) await breathe();
  }
  const rootCopy = importElement(root);
  rootCopy.append(inert.createElementNS(XHTML, "head"), bodyCopy);

  // A copy starts its animations from the beginning, where many pages are still invisible: hold today's values instead.
  const holds = [];
  for (const { effect } of document.getAnimations ? document.getAnimations() : []) {
    const copy = effect && copies.get(effect.target);
    if (!copy || !copy.style || !effect.getKeyframes) continue;
    const style = getComputedStyle(effect.target, effect.pseudoElement || undefined);
    const values = {};
    for (const name of new Set(effect.getKeyframes().flatMap(Object.keys))) {
      const property = name.startsWith("--") ? name : name.replace(/^css(?=Offset|Float)/, "").replace(/[A-Z]/g, (c, at) => `${at ? "-" : ""}${c.toLowerCase()}`);
      const value = style.getPropertyValue(property);
      if (value) values[property] = value;
    }
    if (!effect.pseudoElement) {
      setStyle(copy, values);
      continue;
    }
    if (!copy.hasAttribute("data-atelier-hold")) copy.setAttribute("data-atelier-hold", String(holds.length));
    const declarations = Object.entries(values).map(([name, value]) => `${name}:${value}!important`);
    holds.push(`[data-atelier-hold="${copy.getAttribute("data-atelier-hold")}"]${effect.pseudoElement}{${declarations.join(";")}}`);
  }
  for (const copy of withImages) {
    pending.push(embedUrls(copy.getAttribute("style")).then((css) => copy.setAttribute("style", css)));
  }

  // ---------- Stylesheets ----------

  /** Calls `visit` for each character of some CSS that is not in a string, in brackets, or escaped. */
  const scan = (css, visit) => {
    let quote = "";
    let depth = 0;
    for (let i = 0; i < css.length; i++) {
      const ch = css[i];
      if (ch === "\\") i++;
      else if (quote) quote = ch === quote ? "" : quote;
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0) visit(ch, i);
    }
  };

  /** Limits one selector to the elements of one tree, as a shadow root does. Tree 0 is the page itself. */
  const limitSelector = (selector, tree) => {
    const host = `[data-atelier-host="${tree}"]`;
    const text = selector
      .trim()
      .replace(/:host\(((?:[^()]|\([^()]*\))*)\)/g, (_, condition) => condition.trim() + host)
      .replace(/:host\b(?!-)/g, host);
    let end = text.length;
    let subject = 0;
    scan(text, (ch, i) => {
      if (i > end) return;
      if (ch === ":" && /^:(:|before|after|first-line|first-letter)/.test(text.slice(i, i + 14))) end = i;
      else if (/[\s>+~]/.test(ch)) subject = i + 1;
    });
    const main = text.slice(0, end);
    const pseudo = text.slice(end);
    // The page's own rules win over what a component says about its host.
    if (main.includes(host, subject)) return `:where(${main})${pseudo}`;
    const limited = `${main}:where(${tree ? `[data-atelier-tree="${tree}"]` : ":not([data-atelier-tree])"})`;
    const [, reach, target, rest] = pseudo.match(/^::(slotted|part)\((.*?)\)([^)]*)$/) ?? [];
    if (reach === "slotted") return `${limited} > :where(${target})${rest}`;
    if (reach === "part") return `${limited} [part~="${target.trim()}"]${rest}`;
    return limited + pseudo;
  };
  const limitRules = (css, tree) => {
    let out = "";
    let from = 0;
    scan(css, (ch, i) => {
      if (ch !== ";" && ch !== "{" && ch !== "}") return;
      const text = css.slice(from, i);
      if (ch === "{" && !/^\s*(@|--)/.test(text)) {
        const commas = [];
        scan(text, (c, at) => c === "," && commas.push(at));
        out += [...commas, text.length].map((at, n) => limitSelector(text.slice(n ? commas[n - 1] + 1 : 0, at), tree)).join(",");
      } else out += text;
      out += ch;
      from = i + 1;
    });
    return out + css.slice(from);
  };

  const faceKey = (family, weight, style, range) =>
    [
      family.replace(/["']/g, "").trim().toLowerCase(),
      (weight || "400").replace("normal", "400").replace("bold", "700").trim(),
      (style || "normal").trim(),
      [...(range || "U+0-10FFFF").matchAll(/U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/gi)]
        .map(([, a, b]) => `${parseInt(a.replace(/\?/g, "0"), 16)}-${parseInt(b ?? a.replace(/\?/g, "f"), 16)}`)
        .join(),
    ].join("|");
  const loadedFaces = new Set();
  document.fonts?.forEach((f) => f.status === "loaded" && loadedFaces.add(faceKey(f.family, f.weight, f.style, f.unicodeRange)));

  /** Embeds the fonts this page has loaded, and drops the others. */
  const embedFace = async (block, base) => {
    const get = (name) => block.match(new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([^;}]+)`, "i"))?.[1] ?? "";
    if (!loadedFaces.has(faceKey(get("font-family"), get("font-weight"), get("font-style"), get("unicode-range")))) return "";
    const urls = [...block.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]);
    const best = urls.find((u) => /^data:|woff2/i.test(u)) ?? urls[0];
    if (!best || best.startsWith("data:")) return block;
    try {
      const res = await fetch(best.startsWith("blob:") ? best : absolute(best, base));
      const data = res.ok ? await readAsDataUrl(await res.blob()) : "";
      return data && block.replace(/src\s*:[^;}]+/gi, "").replace("{", `{src:url("${data}");`);
    } catch {
      return "";
    }
  };

  // Answers that depend on the device are written in, because a picture has no device. Nor does it have links.
  const DEVICE = /\(\s*(?:prefers-[\w-]+|(?:any-)?(?:hover|pointer)|forced-colors|scripting|display-mode)\s*(?::\s*[\w-]+\s*)?\)/gi;
  const adapt = (css) =>
    css
      // The copy sits inside an <svg>, which would otherwise be what `:root` means.
      .replace(/:root\b/g, ":where(html):not(._)")
      .replace(/:defined\b/g, ":not(._)")
      .replace(/:(?:-webkit-any-link|any-link|link)\b/g, "[href]")
      .replace(/(color-scheme\s*:\s*)(?:light\s+dark|dark\s+light)\b/gi, `$1${prefersDark ? "dark" : "light"}`)
      .replace(DEVICE, (query) => (matchMedia(query).matches ? "(min-width:0px)" : "(max-width:0px)"));

  const FACE = /@font-face\s*\{[^}]*\}/gi;
  const readSheet = async (href, media, tree, seen) => {
    if (!href || seen.includes(href) || seen.length > 3) return "";
    try {
      const res = await fetch(href);
      return res.ok ? await prepare(await res.text(), href, media, tree, [...seen, href]) : "";
    } catch {
      return "";
    }
  };
  const prepare = async (source, base, media, tree, seen) => {
    const imports = [];
    const own = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@import\s+(?:url\(\s*)?["']?([^"');\s]+)["']?\s*\)?([^;]*);/gi, (_, url, condition) => {
        const isMedia = !/^\s*(layer|supports)/i.test(condition);
        imports.push(readSheet(absolute(url, base), isMedia ? condition.trim() : "", tree, seen));
        return "";
      });
    const faces = (own.match(FACE) ?? []).map((block) => embedFace(block, base));
    const rules = adapt(await embedUrls(own.replace(FACE, ""), base));
    const limited = trees.size > 0 ? limitRules(rules, tree) : rules;
    const css = `${(await Promise.all(imports)).join("\n")}\n${limited}`;
    return `${(await Promise.all(faces)).join("\n")}\n${media && media !== "all" ? `@media ${adapt(media)} {\n${css}\n}` : css}`;
  };
  const sheetText = (sheet) => {
    // What the author wrote is more faithful than the browser's rewrite of it.
    const written = sheet.ownerNode?.localName === "style" ? sheet.ownerNode.textContent : "";
    return written.trim() ? written : [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
  };
  const sheets = [...trees, [document, 0]].flatMap(([scope, tree]) =>
    [...scope.styleSheets, ...(scope.adoptedStyleSheets ?? [])]
      .filter((sheet) => !sheet.disabled && !(sheet.ownerNode?.nodeType === 1 && isUi(sheet.ownerNode)))
      .map((sheet) => {
        const media = sheet.media?.mediaText ?? "";
        try {
          return prepare(sheetText(sheet), sheet.href || document.baseURI, media, tree, []);
        } catch {
          return readSheet(sheet.href, media, tree, []);
        }
      })
  );
  const css = await Promise.all(sheets);
  await Promise.all(pending);

  // ---------- Assemble and draw ----------

  // The page's background belongs to the window, not to <html> or <body>.
  const bodyStyle = getComputedStyle(body);
  const hasBackground = (s) => s.backgroundImage !== "none" || !/^(transparent|rgba\(.*, 0\))$/.test(s.backgroundColor);
  const [ground, groundCopy] = hasBackground(rootStyle) ? [rootStyle, rootCopy] : [bodyStyle, bodyCopy];
  const backdrop = inert.createElementNS(XHTML, "div");
  if (hasBackground(ground)) {
    const height = ground.backgroundAttachment === "fixed" ? layoutH : root.getBoundingClientRect().height;
    const isStretched = ground.backgroundImage.includes("gradient(") && ground.backgroundSize === "auto";
    backdrop.setAttribute(
      "style",
      await embedUrls(
        `background-color:${ground.backgroundColor};background-image:${ground.backgroundImage};` +
          `background-position:${ground.backgroundPosition};background-repeat:${ground.backgroundRepeat};` +
          `background-size:${isStretched ? `100% ${Math.max(1, height)}px` : ground.backgroundSize}`
      )
    );
    setStyle(groundCopy, { background: "none" });
  }
  setStyle(backdrop, { position: "absolute", left: "0", top: "0", width: `${vw}px`, height: `${layoutH}px`, "z-index": "-2147483648" });
  setStyle(rootCopy, {
    width: `${vw}px`,
    margin: "0",
    position: "relative",
    "z-index": "0",
    "color-scheme": isDark ? "dark" : "light",
    // The margin of <body> stays inside <html> in a page.
    ...(rootStyle.display === "block" ? { display: "flow-root" } : {}),
  });
  // Room the studio reserved for its own toolbar.
  if (body.style.paddingTop && root.style.scrollPaddingTop) bodyCopy.style.removeProperty("padding-top");

  const addStyle = (text) => {
    // One element each: a sheet its author forgot to close cannot swallow the next.
    const style = inert.createElementNS(SVG, "style");
    style.textContent = clean(text);
    picture.append(style);
  };
  const window100 = `all:initial!important;color-scheme:${isDark ? "dark" : "light"}!important;display:block!important;width:${vw}px!important;height:${layoutH}px!important;overflow:hidden!important;`;
  const picture = inert.createElementNS(SVG, "svg");
  picture.setAttribute("width", String(vw));
  picture.setAttribute("height", String(layoutH));
  picture.setAttribute("viewBox", `0 0 ${vw} ${layoutH}`);
  picture.setAttribute("style", `${window100}font-size:${rootStyle.fontSize}!important`);
  addStyle(":where(a[href]){color:LinkText;text-decoration:underline}");
  css.forEach(addStyle);
  addStyle(
    `${holds.join("\n")}\n` +
      `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scrollbar-width:none!important;content-visibility:visible!important}` +
      `::-webkit-scrollbar{display:none!important}`
  );
  const holder = inert.createElementNS(SVG, "foreignObject");
  holder.setAttribute("style", window100);
  holder.setAttribute("width", String(vw));
  holder.setAttribute("height", String(layoutH));
  rootCopy.prepend(backdrop);
  holder.append(rootCopy);
  picture.append(holder);

  await breathe();
  const xml = new XMLSerializer().serializeToString(picture);
  if (xml.length > 30_000_000) return null;
  // A blob: URL would make the canvas unreadable.
  const image = await loadImage(await readAsDataUrl(new Blob([xml], { type: "image/svg+xml" })));
  // Safari misplaces shadows when it draws such an image at another size, so draw it 1:1 and shrink that. A narrow
  // window is enlarged right away, to stay sharp.
  const zoom = Math.max(1, OUT_W / crop.w);
  const sharp = document.createElement("canvas");
  sharp.width = Math.round(crop.w * zoom);
  sharp.height = Math.round(crop.h * zoom);
  const out = document.createElement("canvas");
  out.width = OUT_W;
  out.height = OUT_H;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  const paint = () => {
    const sharpCtx = sharp.getContext("2d");
    // What the studio shows behind a page without a background of its own.
    sharpCtx.fillStyle = !isDark ? "#fff" : theme === "dark" ? "#000" : "#121212";
    sharpCtx.fillRect(0, 0, sharp.width, sharp.height);
    sharpCtx.drawImage(image, -crop.x * zoom, -crop.y * zoom, vw * zoom, layoutH * zoom);
    ctx.drawImage(sharp, 0, 0, OUT_W, OUT_H);
  };
  // Browsers decode embedded fonts and images on first use, so the first drawing can miss them.
  paint();
  await pause(250);
  paint();

  const { data } = ctx.getImageData(0, 0, OUT_W, OUT_H);
  let low = 255;
  let high = 0;
  let edges = 0;
  for (let i = 0, last = 0; i < data.length; i += 4) {
    const light = (data[i] + data[i + 1] + data[i + 2]) / 3;
    low = Math.min(low, light);
    high = Math.max(high, light);
    if (Math.abs(light - last) > 15) edges++;
    last = light;
  }
  if (high - low < 6 || root.dataset.theme !== theme) return null;

  const blob = await toBlob(out, canWebp ? "image/webp" : "image/jpeg", 0.84);
  if (!blob) return null;
  const isSparse = edges < (OUT_W * OUT_H) / 100;
  return {
    picture: { bytes: await blob.arrayBuffer(), mimeType: blob.type, viewportWidth: vw },
    loader: loader ?? (isSparse ? ellipsis : null),
    isBlank,
    isSparse,
  };
}
