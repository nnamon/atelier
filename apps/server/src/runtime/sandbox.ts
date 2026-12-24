import { zipSync, strToU8 } from "fflate";
import { normalizeFilePath, type ArtifactDetail } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import { bundleReactFiles } from "./bundler.js";
import { rewriteMarkdownUrls, rewriteHtmlAssetUrls, rewriteProjectUrls, type SandboxResources } from "./resources.js";

export interface SandboxRenderOptions {
  artifact: ArtifactDetail;
  resources: SandboxResources;
  config: AtelierConfig;
  nonce: string;
  theme: "light" | "dark";
  studioMode: boolean;
  publicOrigin: string;
  standaloneExport?: boolean;
  /** Library thumbnail: storage is inert and all motion freezes once the first frames are drawn. */
  previewMode?: boolean;
}

/**
 * Safely neutralizes any closing `</script` sequence (including whitespace/newlines)
 * and escapes `<` in JSON payloads embedded into `<script>` tags.
 */
function safeScriptText(source: string): string {
  return source.replace(/<\/script/gi, "<\\/script");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function safeStyleText(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function buildCsp(config: AtelierConfig, publicOrigin: string): string {
  if (config.sandboxOffline) {
    return [
      `default-src 'self' ${publicOrigin} data: blob: 'unsafe-inline'`,
      `script-src 'unsafe-inline' 'unsafe-eval' blob:`,
      `style-src 'unsafe-inline'`,
      `font-src 'self' ${publicOrigin} data: blob:`,
      `img-src 'self' ${publicOrigin} data: blob:`,
      `connect-src 'self' ${publicOrigin} data: blob:`,
      `media-src 'self' ${publicOrigin} data: blob:`,
      `worker-src blob: data:`,
    ].join("; ");
  }

  const cdnList = config.allowedCdns.join(" ");
  return [
    `default-src 'self' ${publicOrigin} ${cdnList} data: blob: 'unsafe-inline'`,
    `script-src 'unsafe-inline' 'unsafe-eval' ${cdnList} blob:`,
    `style-src 'unsafe-inline' ${cdnList} https://fonts.googleapis.com`,
    `font-src 'self' ${publicOrigin} ${cdnList} https://fonts.gstatic.com data: blob:`,
    `img-src 'self' ${publicOrigin} ${cdnList} https: data: blob:`,
    `connect-src 'self' ${publicOrigin} ${cdnList} data: blob:`,
    `media-src 'self' ${publicOrigin} data: blob:`,
    `worker-src blob: data:`,
  ].join("; ");
}

function buildBridgeScript(opts: SandboxRenderOptions): string {
  const bootstrapData = safeJsonForScript({
    nonce: opts.nonce,
    theme: opts.theme,
    studioMode: opts.studioMode,
    standalone: Boolean(opts.standaloneExport),
    artifact: {
      id: opts.artifact.id,
      slug: opts.artifact.slug,
      title: opts.artifact.title,
      kind: opts.artifact.kind,
      version: opts.artifact.latestVersion,
    },
    assets: opts.resources.assets,
    projectFiles: opts.resources.projectUrls,
    preview: Boolean(opts.previewMode),
  });

  return `
<script>
(function() {
  const CFG = ${bootstrapData};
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

  if (CFG.preview) {
    const freeze = () => {
      window.requestAnimationFrame = () => 0;
      const last = setTimeout(() => {}, 0);
      for (let i = 1; i <= last; i++) clearTimeout(i);
      try { document.getAnimations().forEach((a) => a.pause()); } catch {}
      document.querySelectorAll("video,audio").forEach((m) => m.pause());
      const still = document.createElement("style");
      still.textContent = "*,*::before,*::after{animation-play-state:paused!important;transition:none!important}";
      document.documentElement.appendChild(still);
    };
    window.addEventListener("load", () => setTimeout(freeze, 1800));
  }

  function kvRpc(op, key, value) {
    if (CFG.preview) return Promise.resolve(op === "list" ? {} : undefined);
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
        if (CFG.assets[filename]) return CFG.assets[filename];
        const clean = String(filename).replace(/^\\.?\\//, "");
        return CFG.assets[clean] || filename;
      }
    },
    project: {
      files: CFG.projectFiles,
      url(path) {
        const clean = String(path || "").replace(/^(@project\\/|\\.?\\/)/, "");
        return CFG.projectFiles[clean] || "";
      }
    },
    storage: {
      get: (key) => kvRpc("get", key),
      set: (key, value) => kvRpc("set", key, value),
      delete: (key) => kvRpc("delete", key),
      list: () => kvRpc("list")
    }
  };

  window.addEventListener("error", (ev) => {
    postToHost({
      type: "runtime_error",
      message: ev.message || "Runtime error",
      stack: ev.error && ev.error.stack ? String(ev.error.stack) : undefined
    });
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason;
    postToHost({
      type: "runtime_error",
      message: reason && reason.message ? reason.message : String(reason || "Unhandled promise rejection"),
      stack: reason && reason.stack ? String(reason.stack) : undefined
    });
  });

  // Forward console.error messages cleanly
  const origConsoleError = console.error.bind(console);
  console.error = function(...args) {
    origConsoleError(...args);
    try {
      const msg = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ").slice(0, 400);
      if (msg) postToHost({ type: "runtime_error", message: msg });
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

  function ensurePinLayers() {
    if (!pinStyleTag) {
      pinStyleTag = document.createElement("style");
      pinStyleTag.setAttribute("data-atelier-ui", "1");
      pinStyleTag.textContent = [
        ".atelier-pin-btn{position:absolute;transform:translate(-50%,-50%);display:inline-flex;align-items:center;gap:0;padding:2px;border:0;border-radius:999px;background:var(--pin-color,#2563eb);color:#ffffff;box-shadow:0 0 0 2px var(--atelier-pin-ring,#ffffff),0 2px 6px rgba(0,0,0,0.18);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;font-weight:700;line-height:1;cursor:pointer;opacity:0.88;pointer-events:auto;transition:opacity 120ms ease,transform 120ms ease,padding 120ms ease;z-index:1;}",
        "html[data-theme='dark'] .atelier-pin-btn{--atelier-pin-ring:#000000;}",
        ".atelier-pin-btn:hover,.atelier-pin-btn.is-active{opacity:1;z-index:20;padding:2px 7px 2px 3px;gap:4px;transform:translate(-50%,-50%) scale(1.06);}",
        ".atelier-pin-dot{width:16px;height:16px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;}",
        ".atelier-pin-who{display:none;font-weight:600;white-space:nowrap;}",
        ".atelier-pin-btn:hover .atelier-pin-who,.atelier-pin-btn.is-active .atelier-pin-who{display:inline;}"
      ].join("");
      (document.head || document.documentElement).appendChild(pinStyleTag);
    }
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
    const textQuote = selectedText || (target.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 140);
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
        postToHost({ type: "scroll_top", scrollTop: st, maxScrollTop: maxSt });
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
      const px = typeof msg.topPx === "number" && msg.topPx > 0 ? Math.round(msg.topPx) : 0;
      document.documentElement.style.scrollPaddingTop = px > 0 ? px + "px" : "";
      if (document.body) {
        document.body.style.paddingTop = px > 0 ? px + "px" : "";
      }
      scheduleRepositionPins();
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
})();
</script>`;
}

/**
 * Inlines sibling virtual CSS/JS files referenced by relative `<link>` or `<script>` tags
 * in multi-file `html` artifacts so they work cleanly inside opaque-origin `srcdoc` iframes.
 */
function inlineSiblingHtmlAssets(html: string, files: Record<string, string>): string {
  let out = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?([^"']+)["'][^>]*>/gi,
    (match, href: string) => {
      const content = files[href];
      return content !== undefined ? `<style>\n${safeStyleText(content)}\n</style>` : match;
    }
  );
  out = out.replace(
    /<script\b([^>]*)src=["'](?:\.\/)?([^"']+)["']([^>]*)><\/script>/gi,
    (match, pre: string, src: string, post: string) => {
      const content = files[src];
      return content !== undefined
        ? `<script${pre}${post}>\n${safeScriptText(content)}\n</script>`
        : match;
    }
  );
  return out;
}

export async function renderSandboxHtml(opts: SandboxRenderOptions): Promise<{
  html: string;
  compileMs: number;
  cached: boolean;
}> {
  const { artifact, config, publicOrigin } = opts;
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${buildCsp(config, publicOrigin)}">`;
  const bridge = buildBridgeScript(opts);
  const { resources } = opts;
  const entry = artifact.files[artifact.entryFile] ?? Object.values(artifact.files)[0] ?? "";

  // 1. Direct HTML artifacts (with multi-file sibling CSS/JS inlining)
  if (artifact.kind === "html") {
    const injectHead = `${cspTag}\n${bridge}`;
    const inlinable = { ...artifact.files };
    for (const [path, text] of Object.entries(resources.projectTexts)) inlinable[`@project/${path}`] = text;
    let html = rewriteHtmlAssetUrls(
      rewriteProjectUrls(inlineSiblingHtmlAssets(entry, inlinable), resources.projectUrls),
      resources.assets
    );
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, (_m, attrs: string) => `<head${attrs}>\n${injectHead}`);
    } else if (/<html[^>]*>/i.test(html)) {
      html = html.replace(/<html([^>]*)>/i, (_m, attrs: string) => `<html${attrs}>\n<head>${injectHead}</head>`);
    } else {
      html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">${injectHead}</head><body>${html}</body></html>`;
    }
    return { html, compileMs: 0, cached: true };
  }

  // 2. React / 3D / TSX Deck artifacts (compiled via esbuild VFS)
  if (
    artifact.kind === "react" ||
    artifact.kind === "3d" ||
    (artifact.kind === "deck" && /\.(tsx|ts|jsx|js)$/i.test(artifact.entryFile))
  ) {
    const bundle = await bundleReactFiles(artifact.files, artifact.entryFile, {
      texts: resources.projectTexts,
      urls: resources.projectUrls,
    });
    const tailwindCdn = config.sandboxOffline
      ? ""
      : `<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>`;

    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
${tailwindCdn}
${bridge}
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body, #atelier-root {
    margin: 0;
    padding: 0;
    width: 100%;
    min-height: 100%;
    height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    background: var(--bg, #ffffff);
    color: var(--fg, #000000);
  }
  html[data-theme="dark"], html[data-theme="dark"] body, html[data-theme="dark"] #atelier-root {
    --bg: #000000;
    --fg: #ffffff;
    background: #000000;
    color: #ffffff;
  }
  ${safeStyleText(rewriteProjectUrls(bundle.css, resources.projectUrls))}
</style>
</head>
<body>
<div id="atelier-root"></div>
<script type="module">
${safeScriptText(bundle.code)}
</script>
</body>
</html>`;
    return { html, compileMs: bundle.compileMs, cached: bundle.cached };
  }

  // 3. SVG standalone render
  if (artifact.kind === "svg") {
    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
<style>
  html, body { margin:0; padding:0; width:100%; height:100%; display:grid; place-items:center; background:#fff; color:#000; overflow:auto; }
  html[data-theme="dark"], html[data-theme="dark"] body { background:#000; color:#fff; }
  svg { max-width:100%; max-height:100%; height:auto; }
</style>
${bridge}
</head>
<body>${entry}</body>
</html>`;
    return { html, compileMs: 0, cached: true };
  }

  // 4. Mermaid standalone export
  if (artifact.kind === "mermaid") {
    const safeSrc = safeJsonForScript(entry);
    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
<style>
  html, body { margin:0; padding:24px; width:100%; min-height:100%; display:grid; place-items:center; background:#fff; color:#000; box-sizing:border-box; }
  html[data-theme="dark"], html[data-theme="dark"] body { background:#000; color:#fff; }
</style>
${bridge}
</head>
<body>
<div id="diagram"></div>
<script type="module">
  import mermaid from "https://esm.sh/mermaid@11.6.0";
  const src = ${safeSrc};
  async function draw(theme) {
    mermaid.initialize({ startOnLoad: false, theme: theme === "dark" ? "dark" : "neutral", securityLevel: "strict" });
    const { svg } = await mermaid.render("mmd-" + Date.now(), src);
    document.getElementById("diagram").innerHTML = svg;
  }
  draw(window.atelier.theme);
  window.atelier.onThemeChange(draw);
</script>
</body>
</html>`;
    return { html, compileMs: 0, cached: true };
  }

  // 5. Markdown & Keynote Slide Deck standalone HTML export (safe JSON escaping + deck nav)
  const isDeck = artifact.kind === "deck";
  const safeMd = safeJsonForScript(rewriteMarkdownUrls(entry, resources));
  const katexLink = config.sandboxOffline
    ? ""
    : `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css" />`;

  const html = `<!DOCTYPE html>
<html lang="en" data-theme="${opts.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${cspTag}
${katexLink}
<style>
  html, body { margin:0; padding:0; background:#fff; color:#000; font-family:-apple-system,BlinkMacSystemFont,"Inter",sans-serif; min-height:100vh; }
  html[data-theme="dark"], html[data-theme="dark"] body { background:#000; color:#fff; }
  main { max-width:780px; margin:0 auto; padding:32px 24px; line-height:1.7; font-size:15px; }
  pre, code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; background:rgba(127,127,127,0.12); border-radius:2px; }
  pre { padding:14px; overflow:auto; }
  code { padding:2px 5px; }
  pre code { background:none; padding:0; }
  img, svg { max-width:100%; height:auto; }
  blockquote { margin:16px 0; padding:4px 16px; border-left:2px solid currentColor; opacity:.8; }
  @media print { .deck-nav { display:none; } }
  table { width:100%; border-collapse:collapse; margin:16px 0; }
  th, td { border-bottom:1px solid rgba(127,127,127,0.28); padding:8px; text-align:left; }
  .deck-nav { position:fixed; bottom:0; left:0; right:0; height:40px; border-top:1px solid rgba(127,127,127,0.25); background:inherit; display:flex; align-items:center; justify-content:space-between; padding:0 16px; font-family:ui-monospace,monospace; font-size:12px; }
  .deck-nav button { border:1px solid rgba(127,127,127,0.35); background:transparent; color:inherit; padding:4px 10px; cursor:pointer; }
</style>
${bridge}
</head>
<body>
<main id="md-root"></main>
${isDeck ? `<div class="deck-nav"><button id="prev">← Prev</button><span id="ctr"></span><button id="next">Next →</button></div>` : ""}
<script type="module">
  import { marked } from "https://esm.sh/marked@15.0.12";
  import DOMPurify from "https://esm.sh/dompurify@3.2.4";
  import renderMath from "https://esm.sh/katex@0.16.22/dist/contrib/auto-render.mjs";
  const raw = ${safeMd}.replace(/\\r\\n/g, "\\n").replace(/^---\\n[\\s\\S]*?\\n---\\n/, (m) => /^[\\w-]+:/m.test(m) ? "" : m);
  const enhance = async (el) => {
    renderMath(el, { delimiters: [{ left: "$$", right: "$$", display: true }], throwOnError: false });
    const blocks = el.querySelectorAll("code.language-mermaid");
    if (blocks.length === 0) return;
    const { default: mermaid } = await import("https://esm.sh/mermaid@11.6.0");
    mermaid.initialize({ startOnLoad: false, theme: "${opts.theme === "dark" ? "dark" : "neutral"}", securityLevel: "strict" });
    let n = 0;
    for (const code of blocks) {
      try {
        const { svg } = await mermaid.render("m" + Date.now() + "-" + n++, code.textContent);
        code.parentElement.outerHTML = svg;
      } catch {}
    }
  };
  const root = document.getElementById("md-root");
  if (${isDeck ? "true" : "false"}) {
    const slides = raw.split(/\\n---\\s*\\n/g).map((s) => s.trim()).filter(Boolean);
    let idx = 0;
    const render = () => {
      root.innerHTML = DOMPurify.sanitize(marked.parse(slides[idx] || "", { gfm: true }), { ADD_DATA_URI_TAGS: ["a"] });
      enhance(root);
      document.getElementById("ctr").textContent = (idx + 1) + " / " + slides.length;
    };
    document.getElementById("prev").onclick = () => { idx = Math.max(0, idx - 1); render(); };
    document.getElementById("next").onclick = () => { idx = Math.min(slides.length - 1, idx + 1); render(); };
    window.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === " ") { idx = Math.min(slides.length - 1, idx + 1); render(); }
      if (e.key === "ArrowLeft") { idx = Math.max(0, idx - 1); render(); }
    });
    render();
  } else {
    root.innerHTML = DOMPurify.sanitize(marked.parse(raw, { gfm: true }), { ADD_DATA_URI_TAGS: ["a"] });
    enhance(root);
  }
</script>
</body>
</html>`;
  return { html, compileMs: 0, cached: true };
}

export function exportArtifactZip(
  artifact: ArtifactDetail,
  binaryAssets: Array<{ filename: string; bytes: Uint8Array }> = [],
  sharedFiles: Array<{ path: string; bytes: Uint8Array }> = []
): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [rawPath, content] of Object.entries(artifact.files)) {
    const safePath = normalizeFilePath(rawPath);
    entries[safePath] = strToU8(content);
  }
  for (const asset of binaryAssets) {
    const safeName = normalizeFilePath(asset.filename).replace(/\//g, "_");
    entries[`assets/${safeName}`] = asset.bytes;
  }
  for (const file of sharedFiles) {
    entries[`@project/${normalizeFilePath(file.path)}`] = file.bytes;
  }
  const readme = [
    `# ${artifact.title}`,
    ``,
    `- Slug: \`${artifact.slug}\``,
    `- Kind: \`${artifact.kind}\``,
    `- Entry: \`${artifact.entryFile}\``,
    `- Revision: v${artifact.latestVersion}`,
    `- Assets: ${binaryAssets.length}`,
    `- Exported from Navuln Atelier`,
  ].join("\n");
  if (!entries["README.md"]) {
    entries["README.md"] = strToU8(readme);
  }
  return zipSync(entries, { level: 6 });
}
