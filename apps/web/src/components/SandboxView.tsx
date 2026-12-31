import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  hasSameFiles,
  SANDBOX_STATE_MARK,
  type AnnotationAnchor,
  type AnnotationThread,
  type ArtifactDetail,
  type HostToSandboxPayload,
  type PagePlace,
  type PresenceActor,
  type SandboxPinItem,
  type SandboxState,
  type SandboxToHostMessage,
  type SandboxToHostPayload,
} from "@atelier/shared";
import { api, isTemporary, type SandboxPage } from "../lib/api.js";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";
import { MOD } from "../lib/format.js";
import { stage, takeKeyboard } from "../lib/keyboard.js";
import { addJump, entryKey, navigate, useLocation } from "../lib/nav.js";
import { changePageStorage, loadPageStorage } from "../lib/pageStorage.js";
import { lastPlace, openingPlace, placeOfStep, savePlace } from "../lib/places.js";
import { usePagePrinter } from "../lib/print.js";
import { pause, whenSeen } from "../lib/serverData.js";
import { toast, Unreachable } from "./ui.js";

export interface SandboxHandle {
  capturePng(): Promise<string>;
}

interface SandboxViewProps {
  artifactId: string;
  /** Set for visitors, who only get what is shared. */
  publicSlug?: string;
  /** A saved version. Without one it shows `files`, or for visitors the latest. */
  version?: number;
  /** The live text, and what of it is saved. */
  files?: Record<string, string>;
  saved?: Pick<ArtifactDetail, "latestVersion" | "files">;
  theme: "light" | "dark";
  /** A page that is hidden keeps running, and is only brought up to date once it is shown again. */
  isHidden?: boolean;
  annotateMode?: boolean;
  showPointers?: boolean;
  annotations?: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  /** The comment that somebody wants to see, until `onShown` tells whether what it is about is on the page. */
  wanted?: string | null;
  onShown?: (isThere: boolean) => void;
  /** Everybody who is here, for the colours of their comments. */
  presence?: PresenceActor[];
  remotePresence?: PresenceActor[];
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  onPointerMove?: (pos: { x: number; y: number }) => void;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number, silent?: boolean) => void;
  /** The mouse is at the top of the page, where the bar may be hidden. */
  onTopEdge?: () => void;
  /** Room that the page should leave for the bar. `onInset` tells when it does. */
  topInsetPx: number;
  onInset: (topPx: number) => void;
  onShape: (floatsBar: boolean) => void;
}

/** A page in a frame of its own. */
interface OpenPage {
  nonce: string;
  html: string;
  /** What it was made from, to open it again. */
  source: SandboxPage;
  frame: HTMLIFrameElement | null;
  openedAt: number;
  /** Whether it can be asked something. */
  isReady: boolean;
  hasLeft: boolean;
  /** How often in a row it left right after it was opened. */
  hurriedLeaves: number;
  /** Where it was last told to go. */
  place?: PagePlace;
  insetPx: number;
  floatsBar?: boolean;
  picturesLeft: number;
}

const NOBODY: PresenceActor[] = [];
/** A new version that takes longer than this to look right is shown as it is. */
const MAX_SETTLE_MS = 4_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 5_000;

const newNonce = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const whereTo = (place: PagePlace | undefined) => ({ hash: place?.hash ?? window.location.hash, place: place ?? null });

const PageFrame: React.FC<{ page: OpenPage; isShown: boolean }> = ({ page, isShown }) => {
  const ref = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const frame = ref.current!;
    if (page.frame === frame) return;
    page.frame = frame;
    // Chromium and Firefox start the page at a width of 0 when its frame hasn't been laid out yet.
    frame.getBoundingClientRect();
    frame.srcdoc = page.html;
  }, [page]);
  return (
    <iframe
      {...(isShown ? stage : {})}
      ref={ref}
      title="Navuln Atelier Sandbox"
      inert={!isShown}
      data-noprint
      sandbox="allow-scripts allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox allow-modals allow-pointer-lock"
      allow="fullscreen *; autoplay *; clipboard-write *; gamepad *"
      className={`absolute inset-0 w-full h-full border-0 bg-[var(--bg)] ${isShown ? "z-[1]" : ""}`}
    />
  );
};

/** `atelier.storage`: shared by everyone who opens the artifact in the studio, and kept in the browser for visitors. */
async function answerKv(
  { op, key = "", value }: Extract<SandboxToHostPayload, { type: "kv_request" }>,
  artifactId: string,
  publicSlug: string | undefined
): Promise<unknown> {
  if (publicSlug === undefined) {
    if (op === "list") return Object.fromEntries((await api.listKv(artifactId)).entries.map((e) => [e.key, e.value]));
    if (op === "get") {
      const { found, value: stored } = await api.getKv(artifactId, key);
      return found ? stored : undefined;
    }
    if (op === "set") await api.setKv(artifactId, key, value);
    else await api.deleteKv(artifactId, key);
    return true;
  }

  const prefix = `atelier_pub_kv_${publicSlug}_`;
  if (op === "list") {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith(prefix));
    return Object.fromEntries(keys.map((k) => [k.slice(prefix.length), JSON.parse(localStorage.getItem(k) ?? "null")]));
  }
  if (op === "get") return JSON.parse(localStorage.getItem(prefix + key) ?? "null") ?? undefined;
  if (op === "delete") {
    localStorage.removeItem(prefix + key);
    return true;
  }
  const text = JSON.stringify(value);
  if (text.length > 64 * 1024) throw new Error("Public KV entry > 64KB");
  localStorage.setItem(prefix + key, text);
  return true;
}

export const SandboxView = React.forwardRef<SandboxHandle, SandboxViewProps>((props, ref) => {
  const { artifactId, publicSlug, version, theme, isHidden = false, annotateMode = false, showPointers = true } = props;
  const { annotations = [], pinNumbers, activeAnnotationId, wanted, presence = NOBODY, onPickAnchor, topInsetPx } = props;
  const latest = useRef(props);
  latest.current = props;
  const { step } = useLocation();
  const subject = artifactId;
  const shapeSubject = `bar:${artifactId}`;

  /** The one on screen, and maybe a newer one that is loading underneath. */
  const [pages, setPages] = useState<OpenPage[]>([]);
  const pagesRef = useRef(pages);
  const showPages = (next: OpenPage[]) => {
    pagesRef.current = next;
    setPages(next);
  };
  const [buildError, setBuildError] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<{ nonce: string; message: string } | null>(null);
  const [isUnreachable, setIsUnreachable] = useState(false);
  const isMounted = useRef(false);
  const onCapture = useRef<((res: { dataUrl?: string; error?: string }) => void) | null>(null);

  const post = (page: OpenPage | undefined, msg: HostToSandboxPayload) =>
    page?.frame?.contentWindow?.postMessage({ channel: "atelier-host", nonce: page.nonce, ...msg }, "*");
  const postToAll = (msg: HostToSandboxPayload) => pagesRef.current.forEach((page) => post(page, msg));
  const print = useCallback(() => post(pagesRef.current[0], { type: "print" }), []);

  // -------------------- Opening pages --------------------

  /** Puts a page in place of `former`, or else under the one on screen until it looks right. */
  const open = async (source: SandboxPage, former?: OpenPage) => {
    const stored = await loadPageStorage(artifactId);
    if (!isMounted.current || (former && !pagesRef.current.includes(former))) return;
    const { theme, topInsetPx: insetPx, onInset } = latest.current;
    const place = openingPlace<PagePlace>(subject);
    const state: SandboxState = { ...stored, theme, ...whereTo(place), insetPx };
    const nonce = newNonce();
    const page: OpenPage = {
      nonce,
      html: source.html
        .replace(source.nonce, nonce)
        .replace(SANDBOX_STATE_MARK, () => JSON.stringify(state).replace(/</g, "\\u003c")),
      source,
      frame: null,
      openedAt: Date.now(),
      isReady: false,
      hasLeft: false,
      hurriedLeaves: 0,
      place,
      insetPx,
      picturesLeft: 12,
    };
    if (former) {
      page.hurriedLeaves = page.openedAt - former.openedAt < 2_000 ? former.hurriedLeaves + 1 : 0;
      showPages(pagesRef.current.map((p) => (p === former ? page : p)));
    } else {
      showPages([...pagesRef.current.slice(0, 1), page]);
    }
    if (page === pagesRef.current[0]) onInset(insetPx);
    else setTimeout(() => show(page), MAX_SETTLE_MS);
  };

  /** Lets a new version take the place of the one before it. */
  const show = (page: OpenPage) => {
    const [shown, next] = pagesRef.current;
    if (page !== next || !isMounted.current) return;
    const hadKeyboard = document.activeElement === shown!.frame;
    showPages([page]);
    if (hadKeyboard) page.frame!.focus({ preventScroll: true });
    latest.current.onInset(page.insetPx);
    if (page.floatsBar !== undefined) latest.current.onShape(page.floatsBar);
  };

  // The same text can come in many objects.
  const files = useRef(props.files);
  if (props.files && !hasSameFiles(files.current ?? {}, props.files)) files.current = props.files;
  const shownFiles = files.current;

  const loaded = useRef<{ shownFiles: unknown; version: unknown } | null>(null);
  useEffect(() => {
    if (isHidden || (loaded.current && loaded.current.shownFiles === shownFiles && loaded.current.version === version)) return;
    let isCurrent = true;
    const load = async () => {
      if (pagesRef.current.length > 0) {
        await whenSeen();
        // Somebody may be typing.
        if (version === undefined) await pause(320);
      }
      const { theme, saved } = latest.current;
      const isSaved = saved && shownFiles && hasSameFiles(saved.files, shownFiles);
      let wait = FIRST_RETRY_MS;
      while (isCurrent) {
        try {
          const source = await (publicSlug !== undefined
            ? api.renderPublicSandbox(publicSlug, { theme, version })
            : api.renderSandbox(artifactId, {
                theme,
                ...(version !== undefined ? { version } : isSaved ? { version: saved.latestVersion } : { files: shownFiles }),
              }));
          if (!isCurrent) return;
          loaded.current = { shownFiles, version };
          setBuildError(null);
          setIsUnreachable(false);
          return void open(source);
        } catch (err) {
          if (!isCurrent) return;
          setIsUnreachable(isTemporary(err));
          if (!isTemporary(err)) return setBuildError(err instanceof Error ? err.message : String(err));
          await pause(wait);
          wait = Math.min(2 * wait, MAX_RETRY_MS);
        }
      }
    };
    void load();
    return () => {
      isCurrent = false;
    };
  }, [shownFiles, version, isHidden]);

  useLayoutEffect(() => {
    isMounted.current = true;
    latest.current.onShape(lastPlace<boolean>(shapeSubject) ?? false);
    latest.current.onInset(0);
    return () => {
      isMounted.current = false;
    };
  }, []);

  // -------------------- What the studio tells a page --------------------

  const pins = useMemo<SandboxPinItem[]>(
    () =>
      annotations
        .filter(
          ({ status, anchor: { type, selector, quote, xPct, docX } }) =>
            status === "open" && type !== "general" && [selector, quote, xPct, docX].some((it) => it !== undefined)
        )
        .map((pin, i) => ({
          id: pin.id,
          number: pinNumbers?.get(pin.id) ?? i + 1,
          authorLabel: pin.authorLabel,
          shortLabel: shortActorLabel(pin.authorLabel),
          body: pin.body,
          color: colorForAuthor(pin.authorLabel, pin.authorType, presence),
          active: pin.id === activeAnnotationId,
          anchor: pin.anchor,
        })),
    [annotations, pinNumbers, presence, activeAnnotationId]
  );

  useEffect(() => postToAll({ type: "set_theme", theme }), [theme]);
  useEffect(() => postToAll({ type: "set_annotate_mode", enabled: annotateMode }), [annotateMode]);
  useEffect(() => postToAll({ type: "sync_pins", pins }), [pins]);

  useEffect(() => postToAll({ type: "set_chrome_inset", topPx: topInsetPx }), [topInsetPx]);

  const [shown] = pages;
  useEffect(() => {
    const anchor = annotations.find(({ id }) => id === wanted)?.anchor;
    if (!anchor || isHidden || !shown?.isReady) return;
    if (anchor.type === "general") props.onShown?.(true);
    else post(shown, { type: "show_anchor", anchor });
  }, [wanted, isHidden, shown, shown?.isReady]);

  const lastStep = useRef(step);
  useEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    post(pagesRef.current[0], { type: "go_to", ...whereTo(placeOfStep<PagePlace>(subject)) });
  }, [step]);

  useImperativeHandle(ref, () => ({
    capturePng: () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => onCapture.current?.({ error: "PNG capture timed out" }), 5000);
        onCapture.current = ({ dataUrl, error }) => {
          clearTimeout(timer);
          onCapture.current = null;
          if (dataUrl) resolve(dataUrl);
          else reject(new Error(error ?? "PNG capture unavailable"));
        };
        post(pagesRef.current[0], { type: "capture_request", requestId: "capture" });
      }),
  }));
  usePagePrinter(isHidden ? null : print);

  // -------------------- What a page tells the studio --------------------

  /** Messages from any page. Returns whether it was one of those. */
  const receive = (page: OpenPage, msg: SandboxToHostPayload): boolean => {
    switch (msg.type) {
      case "ready":
        post(page, { type: "set_theme", theme });
        post(page, { type: "set_annotate_mode", enabled: annotateMode });
        post(page, { type: "sync_pins", pins });
        if (page.insetPx !== topInsetPx) post(page, { type: "set_chrome_inset", topPx: topInsetPx });
        if (page === pagesRef.current[0]) takeKeyboard(page.frame);
        page.isReady = true;
        showPages([...pagesRef.current]);
        return true;
      case "settled": {
        // Somebody may have moved on while it was loading.
        const place = placeOfStep<PagePlace>(subject);
        if (!place || isSame(place, page.place)) return show(page), true;
        page.place = place;
        post(page, { type: "go_to", ...whereTo(place) });
        return true;
      }
      case "leaving": {
        // Some pages do nothing but leave.
        const wait = page.hurriedLeaves < 3 ? 0 : 1000 * 2 ** (page.hurriedLeaves - 3);
        page.hasLeft = true;
        setTimeout(() => void open(page.source, page), wait);
        return true;
      }
      case "storage":
        changePageStorage(artifactId, msg.area, msg.changes);
        return true;
      case "kv_request":
        answerKv(msg, artifactId, publicSlug).then(
          (result) => post(page, { type: "kv_response", requestId: msg.requestId, ok: true, result }),
          (err) => post(page, { type: "kv_response", requestId: msg.requestId, ok: false, error: String(err?.message ?? err) })
        );
        return true;
      case "picture": {
        const { theme, viewportWidth, isDraft, bytes, mimeType } = msg;
        const { pictureOf } = page.source;
        if (pictureOf !== null && page.picturesLeft-- > 0 && bytes instanceof ArrayBuffer) {
          // The page wrote this message, so the server checks what is in it. Without it, the card stays as it was.
          const image = new Blob([bytes], { type: String(mimeType) });
          api.savePreview(artifactId, image, { theme, version: pictureOf, viewportWidth, isDraft }).catch(() => {});
        }
        return true;
      }
      case "inset_ready":
        page.insetPx = msg.topPx;
        break;
      case "shape":
        page.floatsBar = msg.floatsBar;
        break;
      case "runtime_error":
        setRuntimeError({ nonce: page.nonce, message: msg.message });
        return true;
    }
    return false;
  };

  /** Messages from the page on screen. */
  const receiveFromShown = (msg: SandboxToHostPayload): void => {
    switch (msg.type) {
      case "place":
        return savePlace(subject, msg.place);
      case "jump":
        savePlace(subject, msg.place);
        // The page is on its way already.
        addJump(msg.hash);
        lastStep.current = entryKey();
        return;
      case "open": {
        const url = new URL(msg.url, window.location.href);
        if (url.origin === window.location.origin) navigate(url.pathname + url.search + url.hash);
        return;
      }
      case "missing":
        return toast(`“${msg.href}” can't be opened from here`, { error: true });
      case "key": {
        const { key, metaKey, ctrlKey, shiftKey } = msg;
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key, metaKey, ctrlKey, shiftKey, bubbles: true, cancelable: true })
        );
        return;
      }
      case "inset_ready":
        return props.onInset(msg.topPx);
      case "shape":
        savePlace(shapeSubject, msg.floatsBar);
        return props.onShape(msg.floatsBar);
      case "top_edge":
        return props.onTopEdge?.();
      case "scroll_top":
        return props.onScrollTop?.(msg.scrollTop, msg.maxScrollTop, msg.isReturning);
      case "pointer_move":
        return props.onPointerMove?.({ x: msg.xPct, y: msg.yPct });
      case "annotate_pick":
        // Somebody is going to write about it. Without this, Firefox would leave the keyboard with the page.
        shown?.frame?.blur();
        return onPickAnchor?.(msg.anchor);
      case "anchor_shown":
        return props.onShown?.(msg.isThere);
      case "select_annotation":
        return props.onSelectAnnotation?.(msg.annotationId);
      case "capture_response":
        return onCapture.current?.(msg);
    }
  };

  const onMessage = useRef<(ev: MessageEvent) => void>(() => {});
  onMessage.current = (ev) => {
    const msg = ev.data as SandboxToHostMessage | undefined;
    if (msg?.channel !== "atelier-sandbox" || ev.origin !== "null") return;
    const page = pagesRef.current.find((p) => p.nonce === msg.nonce && !p.hasLeft);
    // The window of a page that is leaving may be gone by the time this arrives.
    if (!page || (ev.source !== page.frame?.contentWindow && msg.type !== "leaving")) return;
    if (!receive(page, msg) && page === pagesRef.current[0]) receiveFromShown(msg);
  };
  useEffect(() => {
    const listener = (ev: MessageEvent) => onMessage.current(ev);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  // -------------------- On screen --------------------

  const problem =
    buildError !== null
      ? { label: "This version can't be shown", text: buildError, dismiss: () => setBuildError(null) }
      : shown && runtimeError?.nonce === shown.nonce
        ? { label: "Runtime error", text: runtimeError.message, dismiss: () => setRuntimeError(null) }
        : null;
  const pointers = showPointers ? (props.remotePresence ?? NOBODY).filter((p) => p.pointerPct) : [];

  return (
    <div className="relative isolate w-full h-full bg-[var(--bg)] overflow-hidden">
      {pages.map((page, i) => (
        <PageFrame key={page.nonce} page={page} isShown={i === 0} />
      ))}
      {/* Whoever uses the menu of the browser gets to see this. */}
      <p className="print-only">To print this page in full, close this and press {MOD}P.</p>

      {!shown &&
        !problem &&
        (isUnreachable ? (
          <Unreachable />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
            Bundling…
          </div>
        ))}

      {problem && (
        <div
          className={`absolute inset-x-0 bottom-0 z-20 px-3 py-2 border-t border-[var(--danger)] bg-[var(--bg)] text-[11.5px] flex items-start justify-between gap-3 overflow-auto ${
            shown ? "max-h-[40%]" : "top-0"
          }`}
        >
          <span className="mono text-[var(--danger)] py-1 whitespace-pre-wrap break-words min-w-0">
            {problem.label}: {problem.text}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {onPickAnchor && (
              <button
                type="button"
                onClick={() => {
                  onPickAnchor({ type: "general", quote: problem.text.slice(0, 220) });
                  if (shown) problem.dismiss();
                }}
                className="sp-btn sp-btn-solid !py-1 !px-2 !text-[11px]"
              >
                Comment Error
              </button>
            )}
            {shown && (
              <button type="button" onClick={problem.dismiss} className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]">
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {pointers.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
          {pointers.map((actor) => {
            const background = actor.actorType === "agent" ? "var(--live)" : actor.color;
            return (
              <div
                key={actor.actorId}
                style={{ left: `${actor.pointerPct!.x}%`, top: `${actor.pointerPct!.y}%` }}
                className="absolute transition-all duration-100 flex items-center gap-1"
              >
                <span className="w-2 h-2 rounded-full" style={{ background }} />
                <span className="mono text-[11px] font-semibold px-1 py-0.5 rounded-[2px] text-white" style={{ background }}>
                  {actor.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
SandboxView.displayName = "SandboxView";
