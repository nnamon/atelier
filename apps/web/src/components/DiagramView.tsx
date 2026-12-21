import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import { Download, Grid2x2, Minus, Plus, RotateCcw } from "lucide-react";
import type { AnnotationAnchor, AnnotationThread } from "@atelier/shared";
import { sanitizeSvg } from "../lib/markdown.js";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";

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
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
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
      onPickAnchor,
      onSelectAnnotation,
    },
    ref
  ) => {
    const svgWrapRef = useRef<HTMLDivElement>(null);
    const [svgMarkup, setSvgMarkup] = useState<string>("");
    const [error, setError] = useState<string | null>(null);
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [checkerboard, setCheckerboard] = useState(false);
    const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
      null
    );

    useEffect(() => {
      if (kind === "svg") {
        setSvgMarkup(sanitizeSvg(content));
        setError(null);
        return;
      }

      let cancelled = false;
      import("mermaid")
        .then(({ default: mermaid }) => {
          if (cancelled) return;
          mermaid.initialize({
            startOnLoad: false,
            theme: theme === "dark" ? "dark" : "neutral",
            securityLevel: "strict",
          });
          return mermaid.render(`atelier-mmd-${Date.now()}`, content);
        })
        .then((res) => {
          if (!cancelled && res) {
            setSvgMarkup(res.svg);
            setError(null);
          }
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

    const capturePngDataUrl = (): Promise<string> =>
      new Promise((resolve, reject) => {
        const svgEl = svgWrapRef.current?.querySelector("svg");
        if (!svgEl) return reject(new Error("No rendered SVG found"));
        const xml = new XMLSerializer().serializeToString(svgEl);
        const img = new Image();
        img.onload = () => {
          const rect = svgEl.getBoundingClientRect();
          const baseW = Math.max(1, rect.width / Math.max(0.1, zoom) || 800);
          const baseH = Math.max(1, rect.height / Math.max(0.1, zoom) || 500);
          const scale = Math.max(2, 1400 / Math.max(baseW, baseH));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(baseW * scale);
          canvas.height = Math.round(baseH * scale);
          const ctx = canvas.getContext("2d");
          if (!ctx) return reject(new Error("Canvas unavailable"));
          ctx.fillStyle = theme === "dark" ? "#000000" : "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/png"));
        };
        img.onerror = () => reject(new Error("Failed to rasterize SVG"));
        img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
      });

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
      if (!annotateMode || !onPickAnchor || !svgWrapRef.current) return;
      const rect = svgWrapRef.current.getBoundingClientRect();
      const xPct = Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * 1000) / 10;
      const yPct = Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * 1000) / 10;
      const target = e.target as HTMLElement;
      const label = (target.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
      onPickAnchor({
        type: "point",
        selector: target.id ? `#${target.id}` : target.tagName.toLowerCase(),
        quote: label || undefined,
        xPct: Math.min(98, Math.max(2, xPct)),
        yPct: Math.min(98, Math.max(2, yPct)),
      });
    };

    const openPins = annotations.filter(
      (a) => a.status === "open" && a.anchor.xPct !== undefined && a.anchor.yPct !== undefined
    );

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
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setZoom((z) =>
              Math.min(3, Math.max(0.35, Math.round((z - e.deltaY * 0.002) * 100) / 100))
            );
          }
        }}
        onPointerDown={(e) => {
          if (annotateMode || (e.target as HTMLElement).closest("[data-atelier-hud]")) return;
          dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setPan({
            x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
            y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onPointerLeave={() => {
          dragRef.current = null;
        }}
        className={`relative w-full h-full overflow-hidden bg-[var(--bg)] flex items-center justify-center ${
          annotateMode ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"
        }`}
      >
        {annotateMode && (
          <div className="absolute top-0 left-0 right-0 z-20 px-4 py-1.5 text-[11px] mono border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between">
            <span>ANNOTATE MODE — Click anywhere on the diagram to pin</span>
            <span className="text-[var(--live)]">● Active</span>
          </div>
        )}

        {error ? (
          <div className="p-6 max-w-lg mono text-xs text-[var(--danger)] border border-[var(--border)] bg-[var(--bg-subtle)]">
            <div className="font-semibold mb-1">Diagram syntax error</div>
            <pre className="whitespace-pre-wrap">{error}</pre>
          </div>
        ) : (
          /* Pins live inside the same transformed wrapper so zoom & pan never drift */
          <div
            ref={svgWrapRef}
            onClick={handleWrapperClick}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "center center",
            }}
            className="relative p-4 sm:p-6 inline-flex items-center justify-center max-w-full max-h-full"
          >
            <div
              className="max-w-full [&_svg]:max-w-full [&_svg]:h-auto [&_svg]:max-h-[calc(100vh-150px)] [&_svg]:block"
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />
            {openPins.map((pin, idx) => {
              const color = colorForAuthor(pin.authorLabel, pin.authorType);
              const active = pin.id === activeAnnotationId;
              return (
                <button
                  key={pin.id}
                  type="button"
                  data-atelier-hud="1"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation?.(pin.id);
                  }}
                  title={`${pin.authorLabel}: ${pin.body}`}
                  style={{
                    left: `${pin.anchor.xPct}%`,
                    top: `${pin.anchor.yPct}%`,
                    ["--pin-color" as string]: color,
                  }}
                  className={`group absolute -translate-x-1/2 -translate-y-1/2 obs-spatial-pin ${
                    active ? "is-active" : ""
                  }`}
                >
                  <span className="obs-spatial-pin-dot">{pinNumbers?.get(pin.id) ?? idx + 1}</span>
                  <span className="obs-spatial-pin-who">{shortActorLabel(pin.authorLabel)}</span>
                </button>
              );
            })}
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
            onClick={() => setZoom((z) => Math.max(0.35, Math.round((z - 0.15) * 100) / 100))}
            className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            aria-label="Zoom out"
          >
            <Minus size={12} />
          </button>
          <span className="px-2 py-1.5 mono text-[10.5px] border-r border-[var(--border)] text-[var(--fg-muted)]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.15) * 100) / 100))}
            className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            aria-label="Zoom in"
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            title="Reset zoom & pan"
          >
            <RotateCcw size={12} />
          </button>
          <button
            type="button"
            onClick={downloadSvg}
            className="px-2 py-1.5 mono text-[10px] border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            SVG
          </button>
          <button
            type="button"
            onClick={downloadPng}
            className="px-2 py-1.5 mono text-[10px] inline-flex items-center gap-1 hover:bg-[var(--bg-subtle)] cursor-pointer"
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
