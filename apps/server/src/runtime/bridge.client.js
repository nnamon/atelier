// New versions of Chrome return a promise here. An effect such as `() => end.current.scrollIntoView()` hands that to React,
// which takes it for a function and stops the whole page.
for (const owner of [Element.prototype, window]) {
  for (const name of ["scroll", "scrollTo", "scrollBy", "scrollIntoView"]) {
    const native = owner[name];
    if (native) owner[name] = function (...args) { native.apply(this, args); };
  }
}

const themeListeners = new Set();
const pendingKv = new Map();
/** Called with the key and its new value when somebody else changes an entry. */
const storageListeners = new Set();
let currentTheme = CFG.theme;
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
  key = String(key);
  // An address with one of these would lead elsewhere.
  if (["", ".", ".."].includes(key)) return Promise.reject(new Error(`atelier.storage can't use "${key}" as a key`));
  if (op === "set") {
    // JSON is all that is stored. A proxy or something with functions couldn't even be sent.
    try {
      const text = JSON.stringify(value);
      if (text === undefined) op = "delete";
      else value = JSON.parse(text);
    } catch (err) {
      return Promise.reject(err);
    }
  }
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
    }, 60_000);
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
    list: () => kvRpc("list"),
    onChange(listener) {
      if (!CFG.standalone && storageListeners.size === 0) postToHost({ type: "kv_watch" });
      storageListeners.add(listener);
      return () => storageListeners.delete(listener);
    }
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
/** Null for an invalid URL. Older browsers don't have `URL.canParse`. */
function urlOf(address) {
  try {
    return new URL(address, document.baseURI);
  } catch {
    return null;
  }
}

/** Why a script or stylesheet could not be loaded. It may be there, and import from other sites. */
function whatIsMissing(el) {
  const address = el.getAttribute("src") || el.getAttribute("href");
  const file = address ? findFile(address) : null;
  let urls = [address];
  if (!address || file) {
    const text = file?.url.startsWith("data:") ? atob(file.url.replace(/^[^,]*,/, "")) : el.textContent;
    urls = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](https?:[^"']+)/g)].map((m) => m[1]);
  } else if ((urlOf(address)?.origin ?? PAGE_ORIGIN) === PAGE_ORIGIN) {
    return needs([address], "is not part of this artifact");
  }
  const sites = [...new Set(urls.flatMap((url) => urlOf(url)?.host || []))];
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

const comments = atelierComments?.startComments({
  post: postToHost,
  selectorOf: buildSelector,
  scroll(go) {
    stopReturning();
    go();
    // Or it would go back from there when its width changes.
    savePlace();
  },
});

/** What a page without a body can do nothing with. The studio says all of it again when the page is ready. */
const NEEDS_BODY = new Set(["set_annotate_mode", "sync_pins", "show_anchor", "set_chrome_inset", "go_to"]);

window.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (!msg || msg.channel !== "atelier-host" || msg.nonce !== CFG.nonce) return;
  // Scripts in its head may take a while to load.
  if (!document.body && NEEDS_BODY.has(msg.type)) return;
  if (comments?.receive(msg)) return;

  if (msg.type === "kv_response") {
    const pending = pendingKv.get(msg.requestId);
    if (pending) {
      pendingKv.delete(msg.requestId);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || "KV error"));
    }
    return;
  }

  if (msg.type === "kv_changed") {
    // Each on its own, so that an error in one is reported and the others still run.
    for (const listener of storageListeners) queueMicrotask(() => listener(msg.key, msg.value));
    return;
  }

  if (msg.type === "set_theme") {
    applyThemeClass(msg.theme);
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
