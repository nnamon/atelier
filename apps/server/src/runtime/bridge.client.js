const themeListeners = new Set();
const pendingKv = new Map();
let currentTheme = CFG.theme;
let annotateEnabled = false;
let hoverBox = null;
let highlightBox = null;
let canvasShield = null;
let docPinLayer = null;
let fixedPinLayer = null;
let pinStyleTag = null;
let activePins = [];
let pinRafId = 0;
let pinObserversAttached = false;
let reqCounter = 0;

function applyThemeClass(t) {
  currentTheme = t;
  document.documentElement.dataset.theme = t;
  document.documentElement.classList.toggle("dark", t === "dark");
  themeListeners.forEach((fn) => { try { fn(t); } catch {} });
}
applyThemeClass(currentTheme);

function postToHost(msg) {
  if (CFG.standalone) return;
  try {
    window.parent.postMessage(Object.assign({ channel: "atelier-sandbox", nonce: CFG.nonce }, msg), "*");
  } catch {}
}

function kvRpc(op, key, value) {
  if (CFG.standalone) {
    const prefix = "atelier_export_kv_" + CFG.artifact.id + "_";
    try {
      if (op === "get") {
        const raw = localStorage.getItem(prefix + key);
        return Promise.resolve(raw === null ? undefined : JSON.parse(raw));
      }
      if (op === "set") {
        localStorage.setItem(prefix + key, JSON.stringify(value));
        return Promise.resolve(true);
      }
      if (op === "delete") {
        localStorage.removeItem(prefix + key);
        return Promise.resolve(true);
      }
      if (op === "list") {
        const out = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(prefix)) {
            out[k.slice(prefix.length)] = JSON.parse(localStorage.getItem(k) || "null");
          }
        }
        return Promise.resolve(out);
      }
    } catch {
      return Promise.resolve(undefined);
    }
  }

  return new Promise((resolve, reject) => {
    const requestId = "kv_" + (++reqCounter);
    pendingKv.set(requestId, { resolve, reject });
    postToHost({ type: "kv_request", requestId, op, key, value });
    setTimeout(() => {
      if (pendingKv.has(requestId)) {
        pendingKv.delete(requestId);
        reject(new Error("Atelier storage timeout"));
      }
    }, 6000);
  });
}

window.atelier = {
  artifact: CFG.artifact,
  get theme() { return currentTheme; },
  onThemeChange(cb) {
    themeListeners.add(cb);
    return () => themeListeners.delete(cb);
  },
  assets: {
    map: CFG.assets,
    url(filename) {
      if (!filename) return "";
      return (Object.hasOwn(CFG.assets, filename) ? CFG.assets[filename] : findFile(filename)?.url) || filename;
    }
  },
  project: {
    files: CFG.projectFiles,
    url(path) {
      const clean = String(path || "").replace(/^(@project\/|\.?\/)/, "");
      return (Object.hasOwn(CFG.projectFiles, clean) ? CFG.projectFiles[clean] : findFile(`@project/${clean}`)?.url) || "";
    }
  },
  storage: {
    get: (key) => kvRpc("get", key),
    set: (key, value) => kvRpc("set", key, value),
    delete: (key) => kvRpc("delete", key),
    list: () => kvRpc("list")
  }
};

// ---------- What goes wrong ----------

const report = (message) => postToHost({ type: "runtime_error", message });
CFG.problems.forEach(report);

const needs = (what, why) => `This page needs ${what.join(" and ")}, which ${why}`;
const IS_BLOCKED = "Atelier does not let pages load from";
/** Sites that the policy of this page keeps it from. */
const blockedSites = new Set();
document.addEventListener("securitypolicyviolation", ({ blockedURI, effectiveDirective }) => {
  if (!/^https?:/i.test(blockedURI)) return;
  const { host } = new URL(blockedURI);
  blockedSites.add(host);
  // Nothing else tells of these.
  if (effectiveDirective === "frame-src") report(needs([host], IS_BLOCKED));
});

const PAGE_ORIGIN = new URL(document.baseURI).origin;
/** Why a script or stylesheet could not be loaded. It may be there, and import from other sites. */
function whatIsMissing(el) {
  const address = el.getAttribute("src") || el.getAttribute("href");
  const file = address ? findFile(address) : null;
  let urls = [el.src || el.href];
  if (!address || file) {
    const text = file?.url.startsWith("data:") ? atob(file.url.replace(/^[^,]*,/, "")) : el.textContent;
    urls = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](https?:[^"']+)/g)].map((m) => m[1]);
  } else if (new URL(urls[0]).origin === PAGE_ORIGIN) {
    return needs([address], "is not part of this artifact");
  }
  const sites = [...new Set(urls.map((url) => new URL(url).host))];
  const blocked = sites.filter((site) => blockedSites.has(site));
  if (blocked.length > 0) return needs(blocked, IS_BLOCKED);
  return sites.length > 0 ? needs(sites, "did not answer") : "";
}

/** Whether the policy is to blame may only be known a moment after something failed. */
const inAMoment = (handler) => setTimeout(handler, 100);

// Capturing, because the error of an element that fails to load does not bubble.
window.addEventListener("error", (ev) => {
  if (ev instanceof ErrorEvent) {
    // Safari hides them for every script of a page like this one, others only for scripts from another site.
    const isHidden = /^Script error\.?$/.test(ev.message);
    report(isHidden ? "A script failed. This browser only gives details in its console" : ev.message || "Runtime error");
    return;
  }
  const el = ev.target;
  if (el.localName !== "script" && !(el.localName === "link" && /stylesheet/i.test(el.rel))) return;
  inAMoment(() => {
    const message = whatIsMissing(el);
    if (message) report(message);
  });
}, true);

window.addEventListener("unhandledrejection", ({ reason }) => {
  const message = reason?.message || String(reason || "Unhandled promise rejection");
  // This is all that browsers say about a request, and not where it was to go.
  if (!/^(Failed to fetch|NetworkError when|Load failed)/.test(message)) return report(message);
  inAMoment(() => report(blockedSites.size > 0 ? needs([...blockedSites], IS_BLOCKED) : message));
});

// Forward console.error messages cleanly
const origConsoleError = console.error.bind(console);
console.error = function(...args) {
  origConsoleError(...args);
  try {
    const msg = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ").slice(0, 400);
    if (msg) report(msg);
  } catch {}
};

function buildSelector(el) {
  if (!el || el === document.body || el === document.documentElement) return "body";
  if (el.id) return "#" + CSS.escape(el.id);
  const parts = [];
  let cur = el;
  for (let depth = 0; cur && cur !== document.body && cur !== document.documentElement && depth < 6; depth++) {
    if (cur.id) {
      parts.unshift("#" + CSS.escape(cur.id));
      break;
    }
    let part = cur.tagName.toLowerCase();
    if (cur.classList && cur.classList.length > 0) {
      const cls = Array.from(cur.classList).filter((c) => !c.startsWith("atelier-")).slice(0, 2);
      if (cls.length) part += "." + cls.map((c) => CSS.escape(c)).join(".");
    }
    const parent = cur.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
      if (siblings.length > 1) {
        part += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
      }
    }
    parts.unshift(part);
    const candidate = parts.join(" > ");
    try {
      if (document.querySelectorAll(candidate).length === 1) return candidate;
    } catch {}
    cur = parent;
  }
  return parts.join(" > ");
}

/** For what the studio draws on a page. */
function ensureStyles() {
  if (!pinStyleTag) {
    pinStyleTag = document.createElement("style");
    pinStyleTag.setAttribute("data-atelier-ui", "1");
    pinStyleTag.textContent = [
      ".atelier-pin-btn{position:absolute;transform:translate(-50%,-50%);display:inline-flex;align-items:center;gap:0;padding:2px;border:0;border-radius:999px;background:var(--pin-color,#2563eb);color:#ffffff;box-shadow:0 0 0 2px var(--atelier-pin-ring,#ffffff),0 2px 6px rgba(0,0,0,0.18);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;font-weight:700;line-height:1;cursor:pointer;opacity:0.88;pointer-events:auto;transition:opacity 120ms ease,transform 120ms ease,padding 120ms ease;z-index:1;}",
      "html[data-theme='dark'] .atelier-pin-btn{--atelier-pin-ring:#000000;}",
      ".atelier-pin-btn:hover,.atelier-pin-btn.is-active{opacity:1;z-index:20;padding:2px 7px 2px 3px;gap:4px;transform:translate(-50%,-50%) scale(1.06);}",
      ".atelier-pin-dot{width:16px;height:16px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;}",
      ".atelier-pin-who{display:none;font-weight:600;white-space:nowrap;}",
      ".atelier-pin-btn:hover .atelier-pin-who,.atelier-pin-btn.is-active .atelier-pin-who{display:inline;}",
      "@media print{[data-atelier-ui]{display:none!important;}}"
    ].join("");
    (document.head || document.documentElement).appendChild(pinStyleTag);
  }
}

function ensurePinLayers() {
  ensureStyles();
  if (!docPinLayer) {
    docPinLayer = document.createElement("div");
    docPinLayer.setAttribute("data-atelier-ui", "1");
    docPinLayer.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483644;";
    document.documentElement.appendChild(docPinLayer);
  }
  if (!fixedPinLayer) {
    fixedPinLayer = document.createElement("div");
    fixedPinLayer.setAttribute("data-atelier-ui", "1");
    fixedPinLayer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483644;";
    document.documentElement.appendChild(fixedPinLayer);
  }
  if (!pinObserversAttached) {
    pinObserversAttached = true;
    window.addEventListener("resize", scheduleRepositionPins, { passive: true });
    window.addEventListener("load", scheduleRepositionPins, { passive: true });
    // Reposition element-anchored pins if an inner container (not the window) scrolls
    document.addEventListener("scroll", (ev) => {
      if (activePins.length === 0) return;
      const t = ev.target;
      if (t && t !== document && t !== document.documentElement && t !== document.body) {
        scheduleRepositionPins();
      }
    }, true);
    if (typeof ResizeObserver !== "undefined" && document.body) {
      try {
        new ResizeObserver(() => scheduleRepositionPins()).observe(document.body);
      } catch {}
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      try {
        new MutationObserver((records) => {
          for (let i = 0; i < records.length; i++) {
            const target = records[i].target;
            if (target && target.nodeType === 1 && target.closest && target.closest("[data-atelier-ui]")) {
              continue;
            }
            scheduleRepositionPins();
            return;
          }
        }).observe(document.body, { childList: true, subtree: true });
      } catch {}
    }
  }
}

function scheduleRepositionPins() {
  if (activePins.length === 0 || pinRafId) return;
  pinRafId = requestAnimationFrame(() => {
    pinRafId = 0;
    repositionPins();
  });
}

function resolvePinCoords(pin) {
  const a = pin.anchor || {};
  if (a.type === "point") {
    return {
      fixed: true,
      left: (typeof a.xPct === "number" ? a.xPct : 50) + "%",
      top: (typeof a.yPct === "number" ? a.yPct : 50) + "%",
    };
  }

  const sx = window.scrollX || document.documentElement.scrollLeft || 0;
  const sy = window.scrollY || document.documentElement.scrollTop || 0;
  const curDocW = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0, window.innerWidth, 1);

  if (a.selector) {
    try {
      const el = document.querySelector(a.selector);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          const ex = typeof a.elXPct === "number" ? a.elXPct / 100 : 0.5;
          const ey = typeof a.elYPct === "number" ? a.elYPct / 100 : 0.5;
          const px = Math.min(Math.max(14, curDocW - 14), Math.max(14, rect.left + sx + rect.width * ex));
          const py = Math.max(14, rect.top + sy + rect.height * ey);
          return { fixed: false, left: Math.round(px) + "px", top: Math.round(py) + "px" };
        }
      }
    } catch {}
  }

  if (typeof a.docX === "number" && typeof a.docY === "number") {
    const scaledX = a.docWidth ? (a.docX / a.docWidth) * curDocW : a.docX;
    const px = Math.min(Math.max(14, curDocW - 14), Math.max(14, scaledX));
    return { fixed: false, left: Math.round(px) + "px", top: Math.round(Math.max(14, a.docY)) + "px" };
  }

  const fallbackX = Math.min(Math.max(14, curDocW - 14), Math.max(14, ((typeof a.xPct === "number" ? a.xPct : 50) / 100) * window.innerWidth));
  const fallbackY = Math.max(14, ((typeof a.yPct === "number" ? a.yPct : 50) / 100) * window.innerHeight);
  return { fixed: false, left: Math.round(fallbackX) + "px", top: Math.round(fallbackY) + "px" };
}

function repositionPins() {
  if (!docPinLayer || !fixedPinLayer) return;
  for (let i = 0; i < activePins.length; i++) {
    const pin = activePins[i];
    const btn = document.querySelector('button[data-atelier-pin-id="' + CSS.escape(pin.id) + '"]');
    if (!btn) continue;
    const pos = resolvePinCoords(pin);
    const desiredParent = pos.fixed ? fixedPinLayer : docPinLayer;
    if (btn.parentElement !== desiredParent) {
      desiredParent.appendChild(btn);
    }
    btn.style.left = pos.left;
    btn.style.top = pos.top;
  }
}

function renderPins(pins) {
  activePins = Array.isArray(pins) ? pins : [];
  if (activePins.length === 0) {
    if (docPinLayer) docPinLayer.replaceChildren();
    if (fixedPinLayer) fixedPinLayer.replaceChildren();
    return;
  }
  ensurePinLayers();
  docPinLayer.replaceChildren();
  fixedPinLayer.replaceChildren();

  for (let i = 0; i < activePins.length; i++) {
    const pin = activePins[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-atelier-ui", "1");
    btn.setAttribute("data-atelier-pin-id", pin.id);
    btn.className = "atelier-pin-btn" + (pin.active ? " is-active" : "");
    btn.style.setProperty("--pin-color", pin.color || "#2563eb");
    btn.title = (pin.authorLabel || "Pin") + ": " + (pin.body || "");

    const dot = document.createElement("span");
    dot.className = "atelier-pin-dot";
    dot.textContent = String(pin.number);

    const who = document.createElement("span");
    who.className = "atelier-pin-who";
    who.textContent = pin.shortLabel || pin.authorLabel || "";

    btn.appendChild(dot);
    btn.appendChild(who);

    const selectPin = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      postToHost({ type: "select_annotation", annotationId: pin.id });
    };
    btn.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
    });
    btn.addEventListener("click", selectPin);

    const pos = resolvePinCoords(pin);
    btn.style.left = pos.left;
    btn.style.top = pos.top;
    (pos.fixed ? fixedPinLayer : docPinLayer).appendChild(btn);
  }

  // Re-check once after async React/WebGL layout settles
  setTimeout(scheduleRepositionPins, 180);
}

function ensureOverlayBoxes() {
  ensureStyles();
  if (!hoverBox) {
    hoverBox = document.createElement("div");
    hoverBox.setAttribute("data-atelier-ui", "1");
    hoverBox.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:1.5px solid #16A34A;background:rgba(22,163,74,0.08);display:none;transition:all 40ms ease;";
    document.documentElement.appendChild(hoverBox);
  }
  if (!highlightBox) {
    highlightBox = document.createElement("div");
    highlightBox.setAttribute("data-atelier-ui", "1");
    highlightBox.style.cssText = "position:fixed;pointer-events:none;z-index:2147483645;border:2px solid #16A34A;background:rgba(22,163,74,0.12);display:none;";
    document.documentElement.appendChild(highlightBox);
  }
}

function positionBox(box, rect) {
  box.style.left = rect.left + "px";
  box.style.top = rect.top + "px";
  box.style.width = rect.width + "px";
  box.style.height = rect.height + "px";
  box.style.display = "block";
}

function pickAtPoint(clientX, clientY) {
  const target = document.elementFromPoint(clientX, clientY);
  if (!target || (target.closest && target.closest("[data-atelier-ui]"))) return;

  const sel = window.getSelection && window.getSelection();
  const selectedText = sel ? String(sel).trim() : "";
  const textQuote = selectedText || (target.textContent || "").trim().replace(/\s+/g, " ").slice(0, 140);
  const xPct = window.innerWidth > 0 ? Math.round((clientX / window.innerWidth) * 1000) / 10 : 50;
  const yPct = window.innerHeight > 0 ? Math.round((clientY / window.innerHeight) * 1000) / 10 : 50;
  const isCanvas = target.tagName === "CANVAS";

  const sx = window.scrollX || document.documentElement.scrollLeft || 0;
  const sy = window.scrollY || document.documentElement.scrollTop || 0;
  const docWidth = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0, window.innerWidth, 1);
  const docHeight = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, window.innerHeight, 1);
  const rect = target.getBoundingClientRect();
  const elXPct = !isCanvas && rect.width > 0
    ? Math.min(100, Math.max(0, Math.round(((clientX - rect.left) / rect.width) * 1000) / 10))
    : undefined;
  const elYPct = !isCanvas && rect.height > 0
    ? Math.min(100, Math.max(0, Math.round(((clientY - rect.top) / rect.height) * 1000) / 10))
    : undefined;

  postToHost({
    type: "annotate_pick",
    anchor: {
      type: selectedText ? "text" : isCanvas ? "point" : "element",
      selector: buildSelector(target),
      tagName: target.tagName.toLowerCase(),
      quote: textQuote || undefined,
      xPct,
      yPct,
      elXPct,
      elYPct,
      docX: Math.max(0, Math.round(clientX + sx)),
      docY: Math.max(0, Math.round(clientY + sy)),
      docWidth,
      docHeight
    }
  });
}

if (!CFG.standalone) {
  let lastScrollSent = 0;
  window.addEventListener("scroll", () => {
    const now = Date.now();
    const st = window.scrollY || document.documentElement.scrollTop || 0;
    const maxSt = Math.max(0, (document.documentElement.scrollHeight || 0) - window.innerHeight);
    if (st <= 24 || st >= maxSt - 10 || now - lastScrollSent > 60) {
      lastScrollSent = now;
      postToHost({ type: "scroll_top", scrollTop: st, maxScrollTop: maxSt, isReturning });
    }
  }, { passive: true });
}

if (CFG.studioMode) {
  let lastMoveSent = 0;
  document.addEventListener("pointermove", (e) => {
    const now = Date.now();
    if (now - lastMoveSent > 90 && window.innerWidth > 0 && window.innerHeight > 0) {
      lastMoveSent = now;
      postToHost({
        type: "pointer_move",
        xPct: Math.round((e.clientX / window.innerWidth) * 1000) / 10,
        yPct: Math.round((e.clientY / window.innerHeight) * 1000) / 10
      });
    }
    if (!annotateEnabled) return;
    ensureOverlayBoxes();
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || (target.closest && target.closest("[data-atelier-ui]"))) {
      if (hoverBox) hoverBox.style.display = "none";
      return;
    }
    positionBox(hoverBox, target.getBoundingClientRect());
  }, true);

  // Block pointerdown/touchstart during annotateMode so 3D OrbitControls / interactive buttons pause cleanly while pinning
  document.addEventListener("pointerdown", (e) => {
    if (!annotateEnabled) return;
    if (e.target && e.target.closest && e.target.closest("[data-atelier-ui]")) return;
    e.preventDefault();
    e.stopPropagation();
    pickAtPoint(e.clientX, e.clientY);
  }, true);

  document.addEventListener("click", (e) => {
    if (!annotateEnabled) return;
    if (e.target && e.target.closest && e.target.closest("[data-atelier-ui]")) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

window.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (!msg || msg.channel !== "atelier-host" || msg.nonce !== CFG.nonce) return;

  if (msg.type === "kv_response") {
    const pending = pendingKv.get(msg.requestId);
    if (pending) {
      pendingKv.delete(msg.requestId);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || "KV error"));
    }
    return;
  }

  if (msg.type === "set_theme") {
    applyThemeClass(msg.theme);
    return;
  }

  if (msg.type === "set_annotate_mode") {
    annotateEnabled = Boolean(msg.enabled);
    document.documentElement.style.cursor = annotateEnabled ? "crosshair" : "";
    if (!annotateEnabled && hoverBox) hoverBox.style.display = "none";
    if (canvasShield) canvasShield.style.display = annotateEnabled ? "block" : "none";
    return;
  }

  if (msg.type === "sync_pins") {
    renderPins(msg.pins);
    return;
  }

  if (msg.type === "set_chrome_inset") {
    prepareInset(msg.topPx);
    return;
  }

  if (msg.type === "go_to") {
    goTo(msg);
    return;
  }

  if (msg.type === "print") {
    window.print();
    return;
  }

  if (msg.type === "highlight_anchor") {
    ensureOverlayBoxes();
    if (!msg.anchor || !msg.anchor.selector) {
      highlightBox.style.display = "none";
      return;
    }
    try {
      const el = document.querySelector(msg.anchor.selector);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        const paint = () => positionBox(highlightBox, el.getBoundingClientRect());
        paint();
        setTimeout(paint, 320);
        setTimeout(() => { if (highlightBox) highlightBox.style.display = "none"; }, 2400);
      }
    } catch {}
    return;
  }

  if (msg.type === "capture_request") {
    try {
      const canvas = document.querySelector("canvas");
      if (canvas) {
        postToHost({ type: "capture_response", requestId: msg.requestId, dataUrl: canvas.toDataURL("image/png") });
        return;
      }
      const svg = document.querySelector("svg");
      if (svg) {
        const xml = new XMLSerializer().serializeToString(svg);
        const svg64 = btoa(unescape(encodeURIComponent(xml)));
        const img = new Image();
        img.onload = () => {
          const c = document.createElement("canvas");
          const r = svg.getBoundingClientRect();
          const w = Math.max(1, r.width || 800);
          const h = Math.max(1, r.height || 500);
          const scale = Math.max(2, 1200 / Math.max(w, h));
          c.width = Math.round(w * scale);
          c.height = Math.round(h * scale);
          const ctx = c.getContext("2d");
          if (ctx) {
            ctx.fillStyle = currentTheme === "dark" ? "#000000" : "#FFFFFF";
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            postToHost({ type: "capture_response", requestId: msg.requestId, dataUrl: c.toDataURL("image/png") });
          }
        };
        img.onerror = () => postToHost({ type: "capture_response", requestId: msg.requestId, error: "SVG render failed" });
        img.src = "data:image/svg+xml;base64," + svg64;
        return;
      }
      postToHost({ type: "capture_response", requestId: msg.requestId, error: "No canvas or SVG found to capture as PNG" });
    } catch (err) {
      postToHost({ type: "capture_response", requestId: msg.requestId, error: String(err) });
    }
  }
});

window.addEventListener("DOMContentLoaded", () => postToHost({ type: "ready" }));
if (document.readyState !== "loading") postToHost({ type: "ready" });
