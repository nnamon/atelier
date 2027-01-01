import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Grid2x2, Minus, Plus, RotateCcw } from "lucide-react";
import { MAX_SELECTOR, type AnnotationAnchor, type AnnotationThread, type PresenceActor } from "@atelier/shared";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";
import { labelAt, labelIn } from "../lib/articleText.js";
import { sanitizeSvg } from "../lib/markdown.js";
import { drawnMermaid, redrawMermaid, renderMermaid } from "../lib/markdownEnhance.js";

export interface DiagramHandle {
  capturePng(): Promise<string>;
}

interface DiagramViewProps {
  kind: "mermaid" | "svg";
  content: string;
  slug: string;
  theme: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  /** The comment that somebody wants to see, until `onShown` tells whether there is a place for it. */
  wanted?: string | null;
  onShown?: (isThere: boolean) => void;
  /** Everybody who is here, for the colours of their comments. */
  presence?: PresenceActor[];
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  /** Receives one picture of the diagram for its library card. Leave out when the library has a current one. */
  onPicture?: (image: Blob) => void;
}

const PICTURE_W = 960;
const PICTURE_H = 600;
const PICTURE_MARGIN = 36;

/** A comment on a diagram: where it is on the sheet, in percent. */
interface Pin {
  thread: AnnotationThread;
  left: number;
  top: number;
  /** Next to the words that it is about, and not on them. */
  isBeside: boolean;
}

function pinOn(sheet: HTMLElement, thread: AnnotationThread): Pin | undefined {
  const { quote, xPct, yPct } = thread.anchor;
  const label = quote && labelIn(sheet, quote);
  if (label) {
    const [words, box] = [label.getBoundingClientRect(), sheet.getBoundingClientRect()];
    const [left, top] = [(words.right - box.left) / box.width, (words.top - box.top) / box.height];
    return { thread, left: 100 * left, top: 100 * top, isBeside: true };
  }
  return xPct === undefined || yPct === undefined ? undefined : { thread, left: xPct, top: yPct, isBeside: false };
}

export const DiagramView = React.forwardRef<DiagramHandle, DiagramViewProps>(
  (
    {
      kind,
      content,
      slug,
      theme,
      annotateMode,
      annotations,
      pinNumbers,
      activeAnnotationId,
      wanted,
      onShown,
      presence,
      onPickAnchor,
      onSelectAnnotation,
      onPicture,
    },
    ref
  ) => {
    const svgWrapRef = useRef<HTMLDivElement>(null);
    const [lastDrawn, setLastDrawn] = useState("");
    const drawing = useMemo(() => (kind === "svg" ? sanitizeSvg(content) : null), [kind, content]);
    const svgMarkup = drawing ?? drawnMermaid(content, theme) ?? lastDrawn;
    const [error, setError] = useState<string | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const [{ x, y, zoom }, setView] = useState({ x: 0, y: 0, zoom: 1 });
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    const [checkerboard, setCheckerboard] = useState(false);
    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const moved = useRef(false);

    /** Zooms while keeping the point under (clientX, clientY) still; without one, zooms about the center. */
    const zoomBy = (factor: number, clientX?: number, clientY?: number) => {
      const stage = stageRef.current!.getBoundingClientRect();
      const px = (clientX ?? stage.left + stage.width / 2) - (stage.left + stage.width / 2);
      const py = (clientY ?? stage.top + stage.height / 2) - (stage.top + stage.height / 2);
      setView((v) => {
        const next = Math.min(12, Math.max(0.25, v.zoom * factor));
        const k = next / v.zoom;
        return { zoom: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
      });
    };

    // React's wheel listener is passive, so it cannot stop the page itself from zooming.
    useEffect(() => {
      const stage = stageRef.current!;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
        else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      };
      stage.addEventListener("wheel", onWheel, { passive: false });
      return () => stage.removeEventListener("wheel", onWheel);
    }, []);

    // Fit to the stage. An SVG with only a viewBox has no size of its own and would collapse to nothing.
    useLayoutEffect(() => {
      const stage = stageRef.current!;
      const measure = () => {
        const svg = svgWrapRef.current?.querySelector("svg");
        if (!svg) return setSize(null);
        const fixed = (name: string) => {
          const value = svg.getAttribute(name) ?? "";
          return /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? parseFloat(value) : 0;
        };
        if (!svg.hasAttribute("viewBox")) {
          // It would be cut off instead of getting smaller.
          const drawn = svg.getBBox();
          const reach = [fixed("width") || drawn.x + drawn.width || 300, fixed("height") || drawn.y + drawn.height || 150];
          svg.setAttribute("viewBox", `0 0 ${reach.map(Math.ceil).join(" ")}`);
        }
        const box = svg.viewBox.baseVal;
        const width = fixed("width") || box.width || 300;
        const height = fixed("height") || (box.width ? (width * box.height) / box.width : 150);
        const fit = Math.min((stage.clientWidth - 48) / width, (stage.clientHeight - 110) / height);
        const scale = kind === "svg" && !fixed("width") ? fit : Math.min(1, fit);
        setSize({ width: width * Math.max(0.01, scale), height: height * Math.max(0.01, scale) });
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(stage);
      return () => observer.disconnect();
    }, [svgMarkup, kind]);

    const requested = useRef<string | null>(null);
    useEffect(() => {
      if (kind === "svg") return setError(null);

      let cancelled = false;
      const isChange = requested.current !== null && requested.current !== content;
      requested.current = content;
      (isChange ? redrawMermaid(content, theme, () => !cancelled) : renderMermaid(content, theme))
        .then((svg) => {
          if (cancelled || svg === null) return;
          setLastDrawn(svg);
          setError(null);
        })
        .catch((err) => {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : String(err));
          }
        });

      return () => {
        cancelled = true;
      };
    }, [kind, content, theme]);

    /** Draws the diagram on a canvas of the size `fit` chooses for it, inside a margin. */
    const rasterize = (fit: (width: number, height: number) => { width: number; height: number; margin: number }) =>
      new Promise<HTMLCanvasElement>((resolve, reject) => {
        const svgEl = svgWrapRef.current?.querySelector("svg");
        if (!svgEl) return reject(new Error("No rendered SVG found"));
        const xml = new XMLSerializer().serializeToString(svgEl);
        const img = new Image();
        img.onload = () => {
          const rect = svgEl.getBoundingClientRect();
          const baseW = Math.max(1, rect.width / Math.max(0.1, zoom) || 800);
          const baseH = Math.max(1, rect.height / Math.max(0.1, zoom) || 500);
          const { width, height, margin } = fit(baseW, baseH);
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(width);
          canvas.height = Math.round(height);
          const ctx = canvas.getContext("2d");
          if (!ctx) return reject(new Error("Canvas unavailable"));
          ctx.fillStyle = theme === "dark" ? "#000000" : "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const scale = Math.min((canvas.width - 2 * margin) / baseW, (canvas.height - 2 * margin) / baseH);
          const [w, h] = [baseW * scale, baseH * scale];
          ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
          resolve(canvas);
        };
        img.onerror = () => reject(new Error("Failed to rasterize SVG"));
        img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
      });

    const capturePngDataUrl = async (): Promise<string> => {
      const canvas = await rasterize((width, height) => {
        const scale = Math.max(2, 1400 / Math.max(width, height));
        return { width: width * scale, height: height * scale, margin: 0 };
      });
      return canvas.toDataURL("image/png");
    };

    const onPictureRef = useRef(onPicture);
    onPictureRef.current = onPicture;
    const wantsPicture = Boolean(onPicture);
    useEffect(() => {
      if (!svgMarkup || !wantsPicture) return;
      const timer = setTimeout(() => {
        rasterize(() => ({ width: PICTURE_W, height: PICTURE_H, margin: PICTURE_MARGIN })).then(
          (canvas) => canvas.toBlob((image) => image && onPictureRef.current?.(image), "image/webp", 0.9),
          () => {}
        );
      }, 1500);
      return () => clearTimeout(timer);
    }, [svgMarkup, wantsPicture]);

    useImperativeHandle(ref, () => ({
      capturePng: capturePngDataUrl,
    }));

    const downloadSvg = () => {
      const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${slug}.svg`;
      a.click();
      URL.revokeObjectURL(a.href);
    };

    const downloadPng = async () => {
      try {
        const dataUrl = await capturePngDataUrl();
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `${slug}.png`;
        a.click();
      } catch {
        // ignored
      }
    };

    const handleWrapperClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (!annotateMode || !onPickAnchor || !svgWrapRef.current || moved.current) return;
      const rect = svgWrapRef.current.getBoundingClientRect();
      const xPct = Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * 1000) / 10;
      const yPct = Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * 1000) / 10;
      const target = e.target as Element;
      onPickAnchor({
        type: "point",
        // Those of a Mermaid diagram are made up anew each time it is drawn.
        selector: kind === "svg" && target.id && target.id.length < MAX_SELECTOR ? `#${target.id}` : undefined,
        quote: labelAt(target, svgWrapRef.current),
        xPct: Math.min(98, Math.max(2, xPct)),
        yPct: Math.min(98, Math.max(2, yPct)),
      });
    };

    const [pins, setPins] = useState<Pin[]>([]);
    useLayoutEffect(() => {
      const sheet = svgWrapRef.current;
      const open = annotations.filter(({ status }) => status === "open");
      setPins(sheet && svgMarkup ? open.flatMap((it) => pinOn(sheet, it) ?? []) : []);
    }, [annotations, svgMarkup, size]);

    // Somebody wants to see what a comment is about.
    useEffect(() => {
      const thread = annotations.find(({ id }) => id === wanted);
      if (!thread || !svgMarkup || !size) return;
      const pin = pinOn(svgWrapRef.current!, thread);
      onShown?.(pin !== undefined || thread.anchor.quote === undefined);
      if (!pin) return;
      const [sheet, stage] = [svgWrapRef.current!.getBoundingClientRect(), stageRef.current!.getBoundingClientRect()];
      const right = sheet.left + (sheet.width * pin.left) / 100 - stage.left - stage.width / 2;
      const down = sheet.top + (sheet.height * pin.top) / 100 - stage.top - stage.height / 2;
      const isInView = Math.abs(right) < stage.width / 2 - 40 && Math.abs(down) < stage.height / 2 - 40;
      if (!isInView) setView((v) => ({ ...v, x: v.x - right, y: v.y - down }));
    }, [wanted, annotations, svgMarkup, size]);

    const checkerboardStyle: React.CSSProperties | undefined = checkerboard
      ? {
          backgroundImage:
            "linear-gradient(45deg, var(--border-subtle) 25%, transparent 25%), linear-gradient(-45deg, var(--border-subtle) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--border-subtle) 75%), linear-gradient(-45deg, transparent 75%, var(--border-subtle) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }
      : undefined;

    return (
      <div
        style={checkerboardStyle}
        ref={stageRef}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("[data-atelier-hud]")) return;
          moved.current = false;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerMove={(e) => {
          const last = pointers.current.get(e.pointerId);
          if (!last) return;
          const now = { x: e.clientX, y: e.clientY };
          const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
          if (!moved.current && Math.hypot(now.x - last.x, now.y - last.y) < 4) return;
          if (!moved.current) e.currentTarget.setPointerCapture(e.pointerId);
          moved.current = true;
          pointers.current.set(e.pointerId, now);
          if (other) {
            const before = Math.hypot(last.x - other.x, last.y - other.y);
            const after = Math.hypot(now.x - other.x, now.y - other.y);
            if (before > 0) zoomBy(after / before, (now.x + other.x) / 2, (now.y + other.y) / 2);
          } else {
            setView((v) => ({ ...v, x: v.x + now.x - last.x, y: v.y + now.y - last.y }));
          }
        }}
        onPointerUp={(e) => pointers.current.delete(e.pointerId)}
        onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
        className={`relative w-full h-full overflow-hidden touch-none select-none bg-[var(--bg)] flex items-center justify-center ${
          annotateMode ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"
        }`}
      >
        {error && (
          <div
            className={`p-4 max-w-lg max-h-[60%] overflow-auto mono text-xs text-[var(--danger)] border border-[var(--border)] bg-[var(--bg-subtle)] ${
              svgMarkup ? "absolute z-10 left-4 bottom-20" : ""
            }`}
          >
            <div className="font-semibold mb-1">Diagram syntax error</div>
            <pre className="whitespace-pre-wrap m-0">{error}</pre>
            {svgMarkup && <div className="mt-2 text-[var(--fg-muted)]">The diagram is the last one that worked.</div>}
          </div>
        )}
        {(!error || svgMarkup) && (
          /* Pins live inside the same transformed wrapper so zoom & pan never drift */
          <div
            ref={svgWrapRef}
            data-mermaid={kind === "mermaid" ? encodeURIComponent(content) : undefined}
            // Until it is drawn for a light theme, it may still be the one for a dark one.
            data-drawn={kind === "mermaid" && !drawnMermaid(content, theme) ? "dark" : undefined}
            onClick={handleWrapperClick}
            style={{
              transform: `translate(${x}px, ${y}px) scale(${zoom})`,
              transformOrigin: "center center",
            }}
            className={`diagram-sheet relative p-4 sm:p-6 shrink-0 ${size && size.width > size.height ? "print-wide" : ""}`}
          >
            <div
              style={size ?? undefined}
              className="[&_svg]:!w-full [&_svg]:!h-full [&_svg]:!max-w-none [&_svg]:block"
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />
            {pins.map(({ thread: { id, authorLabel, authorType, body }, left, top, isBeside }) => (
              <button
                key={id}
                type="button"
                data-atelier-hud="1"
                data-ann-id={id}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectAnnotation?.(id);
                }}
                title={`${authorLabel}: ${body}`}
                style={{
                  left: `${left}%`,
                  top: `${top}%`,
                  // As large as ever when somebody zooms in to see what is there.
                  scale: `${1 / zoom}`,
                  translate: isBeside ? `calc(-50% + ${11 / zoom}px) calc(-50% - ${7 / zoom}px)` : "-50% -50%",
                  ["--pin-color" as string]: colorForAuthor(authorLabel, authorType, presence),
                }}
                className={`absolute obs-spatial-pin ${id === activeAnnotationId ? "is-active" : ""}`}
              >
                <span className="obs-spatial-pin-dot">{pinNumbers?.get(id) ?? "·"}</span>
                <span className="obs-spatial-pin-who">{shortActorLabel(authorLabel)}</span>
              </button>
            ))}
          </div>
        )}

        {/* Absolute HUD stays inside the stage and NEVER collides with Phone bottom nav */}
        <div
          data-atelier-hud="1"
          className="absolute bottom-3 right-3 z-10 inline-flex items-center border border-[var(--border)] bg-[var(--bg)]"
          onClick={(e) => e.stopPropagation()}
        >
          {kind === "svg" && (
            <button
              type="button"
              onClick={() => setCheckerboard((v) => !v)}
              className={`px-2 py-1.5 border-r border-[var(--border)] cursor-pointer ${
                checkerboard ? "bg-[var(--bg-subtle)] text-[var(--fg)]" : "text-[var(--fg-muted)]"
              }`}
              title="Toggle transparency grid"
            >
              <Grid2x2 size={12} />
            </button>
          )}
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.25)}
            className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            aria-label="Zoom out"
          >
            <Minus size={12} />
          </button>
          <span className="px-2 py-1.5 mono text-[11px] border-r border-[var(--border)] text-[var(--fg-muted)]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomBy(1.25)}
            className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            aria-label="Zoom in"
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            onClick={() => setView({ x: 0, y: 0, zoom: 1 })}
            className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            title="Fit to view"
            aria-label="Fit to view"
          >
            <RotateCcw size={12} />
          </button>
          <button
            type="button"
            onClick={downloadSvg}
            className="px-2 py-1.5 mono text-[11px] border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            SVG
          </button>
          <button
            type="button"
            onClick={downloadPng}
            className="px-2 py-1.5 mono text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <Download size={11} />
            PNG
          </button>
        </div>
      </div>
    );
  }
);
DiagramView.displayName = "DiagramView";
