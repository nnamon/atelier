import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type {
  AnnotationAnchor,
  AnnotationThread,
  HostToSandboxMessage,
  PresenceActor,
  SandboxPinItem,
  SandboxToHostMessage,
} from "@atelier/shared";
import { api } from "../lib/api.js";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";

export interface SandboxHandle {
  capturePng(): Promise<string>;
  highlightAnchor(anchor: AnnotationAnchor | null): void;
}

interface SandboxViewProps {
  artifactIdOrSlug: string;
  files?: Record<string, string>;
  version?: number;
  theme: "light" | "dark";
  publicMode?: boolean;
  annotateMode?: boolean;
  showPointers?: boolean;
  annotations?: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  remotePresence?: PresenceActor[];
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  onPointerMove?: (pos: { x: number; y: number }) => void;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number) => void;
  topInsetPx?: number;
  onRuntimeError?: (err: { message: string; stack?: string }) => void;
  onKvMutated?: () => void;
}

function makeNonce(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

type HostPayload = HostToSandboxMessage extends infer U
  ? U extends HostToSandboxMessage
    ? Omit<U, "channel" | "nonce">
    : never
  : never;

export const SandboxView = React.forwardRef<SandboxHandle, SandboxViewProps>(
  (
    {
      artifactIdOrSlug,
      files,
      version,
      theme,
      publicMode = false,
      annotateMode = false,
      showPointers = true,
      annotations = [],
      pinNumbers,
      activeAnnotationId,
      remotePresence = [],
      onPickAnchor,
      onSelectAnnotation,
      onPointerMove,
      onScrollTop,
      topInsetPx = 0,
      onRuntimeError,
      onKvMutated,
    },
    ref
  ) => {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const activeNonceRef = useRef<string>(makeNonce());
    /** The version the page on screen may send pictures of, and how many more. */
    const picturesRef = useRef<{ version: number | null; left: number }>({ version: null, left: 0 });
    const captureResolverRef = useRef<((res: { dataUrl?: string; error?: string }) => void) | null>(
      null
    );

    const [srcdoc, setSrcdoc] = useState<string>("");
    const [bundleError, setBundleError] = useState<string | null>(null);
    const [runtimeError, setRuntimeError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    const postToIframe = (msg: HostPayload) => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage({ channel: "atelier-host", nonce: activeNonceRef.current, ...msg }, "*");
    };

    useImperativeHandle(ref, () => ({
      capturePng() {
        return new Promise((resolve, reject) => {
          const requestId = `cap_${Date.now()}`;
          captureResolverRef.current = ({ dataUrl, error }) => {
            if (dataUrl) resolve(dataUrl);
            else reject(new Error(error ?? "PNG capture unavailable"));
          };
          postToIframe({ type: "capture_request", requestId });
          setTimeout(() => {
            if (captureResolverRef.current) {
              captureResolverRef.current = null;
              reject(new Error("PNG capture timed out"));
            }
          }, 5000);
        });
      },
      highlightAnchor(anchor) {
        postToIframe({ type: "highlight_anchor", anchor });
      },
    }));

    const filesKey = files ? JSON.stringify(files) : "";
    useEffect(() => {
      let cancelled = false;
      const timer = setTimeout(async () => {
        setLoading(true);
        setRuntimeError(null);
        const nextNonce = makeNonce();
        try {
          const res = publicMode
            ? await api.renderPublicSandbox(artifactIdOrSlug, theme, nextNonce, version)
            : await api.renderSandbox(artifactIdOrSlug, {
                files,
                version,
                theme,
                nonce: nextNonce,
              });
          if (!cancelled) {
            // Commit nonce atomically with srcdoc so in-flight builds don't break active iframe RPCs
            activeNonceRef.current = res.nonce;
            picturesRef.current = { version: res.pictureOf, left: 12 };
            setSrcdoc(res.html);
            setBundleError(null);
          }
        } catch (err) {
          if (!cancelled) {
            setBundleError(err instanceof Error ? err.message : String(err));
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      }, files ? 320 : 0);

      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [artifactIdOrSlug, filesKey, version, publicMode]);

    const sandboxPins = useMemo<SandboxPinItem[]>(() => {
      if (publicMode) return [];
      return annotations
        .filter(
          (a) =>
            a.status === "open" &&
            (a.anchor.selector !== undefined ||
              (a.anchor.xPct !== undefined && a.anchor.yPct !== undefined) ||
              (a.anchor.docX !== undefined && a.anchor.docY !== undefined))
        )
        .map((pin, idx) => ({
          id: pin.id,
          number: pinNumbers?.get(pin.id) ?? idx + 1,
          authorLabel: pin.authorLabel,
          shortLabel: shortActorLabel(pin.authorLabel),
          body: pin.body,
          color: colorForAuthor(pin.authorLabel, pin.authorType, remotePresence),
          active: pin.id === activeAnnotationId,
          anchor: pin.anchor,
        }));
    }, [annotations, pinNumbers, remotePresence, activeAnnotationId, publicMode]);

    const sandboxPinsRef = useRef<SandboxPinItem[]>(sandboxPins);
    sandboxPinsRef.current = sandboxPins;
    const topInsetRef = useRef<number>(topInsetPx);
    topInsetRef.current = topInsetPx;

    useEffect(() => {
      postToIframe({ type: "set_theme", theme });
    }, [theme]);

    useEffect(() => {
      postToIframe({ type: "set_annotate_mode", enabled: annotateMode });
    }, [annotateMode]);

    useEffect(() => {
      postToIframe({ type: "sync_pins", pins: sandboxPins });
    }, [sandboxPins]);

    useEffect(() => {
      postToIframe({ type: "set_chrome_inset", topPx: topInsetPx });
    }, [topInsetPx]);

    useEffect(() => {
      const handleMessage = async (ev: MessageEvent) => {
        // Strict source + opaque null origin check
        if (ev.source !== iframeRef.current?.contentWindow || ev.origin !== "null") return;
        const msg = ev.data as SandboxToHostMessage | undefined;
        if (!msg || msg.channel !== "atelier-sandbox" || msg.nonce !== activeNonceRef.current) {
          return;
        }

        if (msg.type === "ready") {
          postToIframe({ type: "set_theme", theme });
          postToIframe({ type: "set_annotate_mode", enabled: annotateMode });
          postToIframe({ type: "sync_pins", pins: sandboxPinsRef.current });
          postToIframe({ type: "set_chrome_inset", topPx: topInsetRef.current });
          return;
        }

        if (msg.type === "runtime_error") {
          setRuntimeError(msg.message);
          onRuntimeError?.({ message: msg.message, stack: msg.stack });
          return;
        }

        if (msg.type === "annotate_pick") {
          onPickAnchor?.(msg.anchor);
          return;
        }

        if (msg.type === "select_annotation") {
          onSelectAnnotation?.(msg.annotationId);
          return;
        }

        if (msg.type === "pointer_move") {
          onPointerMove?.({ x: msg.xPct, y: msg.yPct });
          return;
        }

        if (msg.type === "scroll_top") {
          if (typeof msg.scrollTop === "number" && Number.isFinite(msg.scrollTop)) {
            onScrollTop?.(
              msg.scrollTop,
              typeof msg.maxScrollTop === "number" && Number.isFinite(msg.maxScrollTop)
                ? msg.maxScrollTop
                : undefined
            );
          }
          return;
        }

        if (msg.type === "picture") {
          const { version } = picturesRef.current;
          if (version === null || picturesRef.current.left-- <= 0 || !(msg.bytes instanceof ArrayBuffer)) return;
          const image = new Blob([msg.bytes], { type: String(msg.mimeType) });
          // The page wrote this message, so the server checks what is in it. Without it, the card stays as it was.
          const { theme, viewportWidth, isDraft } = msg;
          api.savePreview(artifactIdOrSlug, image, { theme, version, viewportWidth, isDraft }).catch(() => {});
          return;
        }

        if (msg.type === "capture_response") {
          const resolver = captureResolverRef.current;
          captureResolverRef.current = null;
          resolver?.({ dataUrl: msg.dataUrl, error: msg.error });
          return;
        }

        if (msg.type === "kv_request") {
          try {
            if (publicMode) {
              const prefix = `atelier_pub_kv_${artifactIdOrSlug}_`;
              let result: unknown = undefined;
              if (msg.op === "get" && msg.key) {
                const raw = localStorage.getItem(prefix + msg.key);
                result = raw === null ? undefined : JSON.parse(raw);
              } else if (msg.op === "set" && msg.key) {
                const serialized = JSON.stringify(msg.value);
                if (serialized.length > 64 * 1024) throw new Error("Public KV entry > 64KB");
                localStorage.setItem(prefix + msg.key, serialized);
                result = true;
              } else if (msg.op === "delete" && msg.key) {
                localStorage.removeItem(prefix + msg.key);
                result = true;
              } else if (msg.op === "list") {
                const out: Record<string, unknown> = {};
                for (let i = 0; i < localStorage.length; i++) {
                  const k = localStorage.key(i);
                  if (k && k.startsWith(prefix)) {
                    out[k.slice(prefix.length)] = JSON.parse(localStorage.getItem(k) || "null");
                  }
                }
                result = out;
              }
              postToIframe({ type: "kv_response", requestId: msg.requestId, ok: true, result });
              return;
            }

            let result: unknown = undefined;
            if (msg.op === "list") {
              const { entries } = await api.listKv(artifactIdOrSlug);
              result = Object.fromEntries(entries.map((e) => [e.key, e.value]));
            } else if (msg.op === "get" && msg.key) {
              const res = await api.getKv(artifactIdOrSlug, msg.key);
              result = res.found ? res.value : undefined;
            } else if (msg.op === "set" && msg.key) {
              await api.setKv(artifactIdOrSlug, msg.key, msg.value);
              result = true;
              onKvMutated?.();
            } else if (msg.op === "delete" && msg.key) {
              await api.deleteKv(artifactIdOrSlug, msg.key);
              result = true;
              onKvMutated?.();
            }
            postToIframe({ type: "kv_response", requestId: msg.requestId, ok: true, result });
          } catch (err) {
            postToIframe({
              type: "kv_response",
              requestId: msg.requestId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      };

      window.addEventListener("message", handleMessage);
      return () => window.removeEventListener("message", handleMessage);
    }, [
      artifactIdOrSlug,
      publicMode,
      theme,
      annotateMode,
      onPickAnchor,
      onSelectAnnotation,
      onPointerMove,
      onScrollTop,
      topInsetPx = 0,
      onRuntimeError,
      onKvMutated,
    ]);

    const pointers = showPointers ? remotePresence.filter((p) => p.pointerPct) : [];

    return (
      <div className="relative w-full h-full bg-[var(--bg)] overflow-hidden flex flex-col">
        <div className="relative flex-1 min-h-0 w-full">
          {bundleError ? (
            <div className="p-6 mono text-xs text-[var(--danger)] overflow-auto h-full flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold uppercase tracking-wider">Bundle Error</span>
                {onPickAnchor && (
                  <button
                    type="button"
                    onClick={() =>
                      onPickAnchor({ type: "general", quote: bundleError.slice(0, 220) })
                    }
                    className="sp-btn sp-btn-solid !py-1 !px-2.5"
                  >
                    Comment Error
                  </button>
                )}
              </div>
              <pre className="whitespace-pre-wrap border border-[var(--border)] p-4 bg-[var(--bg-subtle)]">
                {bundleError}
              </pre>
            </div>
          ) : (
            <iframe
              ref={iframeRef}
              title="Navuln Atelier Sandbox"
              // Nothing, rather than "", until the page is here. Chromium can leave a frame that is still loading an
              // empty page blank for good, and starts a page at a width of 0 in a frame created together with it.
              srcDoc={srcdoc || undefined}
              sandbox="allow-scripts allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox"
              className="w-full h-full border-0 block bg-[var(--bg)]"
            />
          )}

          {loading && !srcdoc && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg)] mono text-xs text-[var(--fg-muted)]">
              Bundling…
            </div>
          )}

          {runtimeError && (
            <div className="absolute bottom-0 left-0 right-0 z-20 px-3 py-2 border-t border-[var(--danger)] bg-[var(--bg)] text-[11.5px] flex items-center justify-between gap-3">
              <span className="mono text-[var(--danger)] truncate">
                Runtime error: {runtimeError}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {onPickAnchor && (
                  <button
                    type="button"
                    onClick={() => {
                      onPickAnchor({ type: "general", quote: runtimeError.slice(0, 180) });
                      setRuntimeError(null);
                    }}
                    className="sp-btn sp-btn-solid !py-1 !px-2 !text-[11px]"
                  >
                    Comment Error
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setRuntimeError(null)}
                  className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {!publicMode && pointers.length > 0 && (
            <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
              {pointers.map((actor) => (
                <div
                  key={actor.actorId}
                  style={{
                    left: `${actor.pointerPct!.x}%`,
                    top: `${actor.pointerPct!.y}%`,
                  }}
                  className="absolute transition-all duration-100 flex items-center gap-1"
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{
                      background: actor.actorType === "agent" ? "var(--live)" : actor.color,
                    }}
                  />
                  <span
                    className="mono text-[11px] font-semibold px-1 py-0.5 rounded-[2px] text-white"
                    style={{
                      background: actor.actorType === "agent" ? "var(--live)" : actor.color,
                    }}
                  >
                    {actor.label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
);
SandboxView.displayName = "SandboxView";
