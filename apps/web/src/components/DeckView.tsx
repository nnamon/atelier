import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Grid, Maximize2, Minimize2 } from "lucide-react";
import type { AnnotationAnchor, AnnotationThread } from "@atelier/shared";
import { renderSafeMarkdown, splitMarkdownSlides } from "../lib/markdown.js";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";

interface DeckViewProps {
  markdown: string;
  theme?: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  slideIndex: number;
  onSlideChange: (idx: number) => void;
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
}

export const DeckView: React.FC<DeckViewProps> = ({
  markdown,
  theme = "light",
  annotateMode,
  annotations,
  pinNumbers,
  activeAnnotationId,
  slideIndex,
  onSlideChange,
  onPickAnchor,
  onSelectAnnotation,
}) => {
  const outerRef = useRef<HTMLDivElement>(null);
  const slideStageRef = useRef<HTMLDivElement>(null);
  const slideContentRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef<number | null>(null);
  const [gridOpen, setGridOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const slides = useMemo(() => splitMarkdownSlides(markdown), [markdown]);
  const safeIdx = Math.min(Math.max(0, slideIndex), slides.length - 1);
  const slideHtml = useMemo(() => renderSafeMarkdown(slides[safeIdx] ?? ""), [slides, safeIdx]);

  // Render embedded Mermaid blocks on the active slide
  useEffect(() => {
    const root = slideStageRef.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>(".atelier-mermaid");
    if (nodes.length === 0) return;

    let cancelled = false;
    import("mermaid").then(({ default: mermaid }) => {
      if (cancelled) return;
      mermaid.initialize({
        startOnLoad: false,
        theme: theme === "dark" ? "dark" : "neutral",
        securityLevel: "strict",
        htmlLabels: false,
        flowchart: { htmlLabels: false },
      });
      nodes.forEach(async (el, idx) => {
        const code = decodeURIComponent(el.dataset.mermaid ?? "");
        if (!code) return;
        try {
          const { svg } = await mermaid.render(`deck-mmd-${Date.now()}-${idx}`, code);
          if (!cancelled) el.innerHTML = svg;
        } catch {
          if (!cancelled) {
            const pre = document.createElement("pre");
            pre.textContent = code;
            el.replaceChildren(pre);
          }
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [slideHtml, theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Escape" && gridOpen) {
        e.preventDefault();
        setGridOpen(false);
        return;
      }
      if (e.key === "ArrowRight" || e.key === "PageDown" || (e.key === " " && tag !== "BUTTON")) {
        e.preventDefault();
        onSlideChange(Math.min(slides.length - 1, safeIdx + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        onSlideChange(Math.max(0, safeIdx - 1));
      } else if (e.key === "Home") {
        onSlideChange(0);
      } else if (e.key === "End") {
        onSlideChange(slides.length - 1);
      } else if (e.key.toLowerCase() === "g") {
        setGridOpen((v) => !v);
      } else if (e.key.toLowerCase() === "f") {
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [safeIdx, slides.length, gridOpen, onSlideChange]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = () => {
    if (!outerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      outerRef.current.requestFullscreen().catch(() => {});
    }
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode || !onPickAnchor || !slideContentRef.current) return;
    const rect = slideContentRef.current.getBoundingClientRect();
    const xPct = Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * 1000) / 10;
    const yPct = Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * 1000) / 10;
    const target = e.target as HTMLElement;
    const quote = (target.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    onPickAnchor({
      type: "point",
      slideIndex: safeIdx,
      quote: quote || `Slide ${safeIdx + 1}`,
      xPct: Math.min(98, Math.max(2, xPct)),
      yPct: Math.min(98, Math.max(2, yPct)),
    });
  };

  const slidePins = annotations.filter(
    (a) =>
      a.status === "open" &&
      (a.anchor.slideIndex ?? 0) === safeIdx &&
      a.anchor.xPct !== undefined &&
      a.anchor.yPct !== undefined
  );

  const progressPct = ((safeIdx + 1) / Math.max(1, slides.length)) * 100;

  return (
    <div
      ref={outerRef}
      className="relative w-full h-full flex flex-col bg-[var(--bg)] select-none"
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null || annotateMode) return;
        const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current;
        touchStartX.current = null;
        if (dx < -45) onSlideChange(Math.min(slides.length - 1, safeIdx + 1));
        if (dx > 45) onSlideChange(Math.max(0, safeIdx - 1));
      }}
    >
      {annotateMode && !gridOpen && (
        <div className="px-4 py-1.5 text-[11px] mono border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between shrink-0">
          <span>ANNOTATE SLIDE {safeIdx + 1} — Click anywhere on slide to pin</span>
          <span className="text-[var(--live)]">● Active</span>
        </div>
      )}

      {gridOpen ? (
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 bg-[var(--bg-subtle)]">
          {slides.map((s, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => {
                onSlideChange(idx);
                setGridOpen(false);
              }}
              className={`text-left p-5 bg-[var(--bg)] border cursor-pointer flex flex-col justify-between min-h-[160px] ${
                idx === safeIdx ? "border-[var(--fg)] ring-1 ring-[var(--fg)]" : "border-[var(--border)]"
              }`}
            >
              <div className="mono text-[10px] text-[var(--fg-muted)] mb-2">
                SLIDE {String(idx + 1).padStart(2, "0")}
              </div>
              <div
                className="text-xs line-clamp-5 text-[var(--fg)]"
                dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(s) }}
              />
            </button>
          ))}
        </div>
      ) : (
        <div
          ref={slideStageRef}
          onClick={handleStageClick}
          className={`relative flex-1 overflow-y-auto flex flex-col px-6 sm:px-16 py-8 ${
            annotateMode ? "cursor-crosshair" : ""
          }`}
        >
          {/* my-auto prevents flexbox top clipping on tall slides; pins anchor inside slide content so they scroll with tall slides */}
          <div ref={slideContentRef} className="relative w-full max-w-3xl mx-auto my-auto">
            <div className="mono text-[10.5px] uppercase tracking-widest text-[var(--fg-muted)] mb-4">
              SLIDE {String(safeIdx + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
            </div>
            <div
              className="swiss-prose !p-0 !max-w-none [&_h1]:!text-3xl sm:[&_h1]:!text-5xl [&_h1]:!border-0 [&_h1]:!pb-0 [&_h2]:!text-2xl sm:[&_h2]:!text-3xl [&_p]:!text-base sm:[&_p]:!text-lg [&_li]:!text-base sm:[&_li]:!text-lg"
              dangerouslySetInnerHTML={{ __html: slideHtml }}
            />

            {slidePins.map((pin, idx) => {
              const color = colorForAuthor(pin.authorLabel, pin.authorType);
              const active = pin.id === activeAnnotationId;
              return (
                <button
                  key={pin.id}
                  type="button"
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
        </div>
      )}

      {/* 1px Keynote progress hairline */}
      <div className="h-[2px] w-full bg-[var(--border-subtle)] shrink-0">
        <div
          className="h-full bg-[var(--fg)] transition-all duration-150"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Minimal bottom hairline control bar */}
      <div className="h-10 px-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="sp-btn sp-btn-ghost min-h-[32px] min-w-[32px] !px-2 !py-1"
            disabled={safeIdx === 0}
            onClick={() => onSlideChange(Math.max(0, safeIdx - 1))}
            aria-label="Previous slide"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="sp-btn sp-btn-ghost min-h-[32px] min-w-[32px] !px-2 !py-1"
            disabled={safeIdx >= slides.length - 1}
            onClick={() => onSlideChange(Math.min(slides.length - 1, safeIdx + 1))}
            aria-label="Next slide"
          >
            <ChevronRight size={14} />
          </button>
        </div>

        <span className="mono text-[11px] text-[var(--fg-muted)]">
          {String(safeIdx + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
        </span>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="sp-btn sp-btn-ghost min-h-[32px] !px-2 !py-1"
            data-active={gridOpen}
            onClick={() => setGridOpen((v) => !v)}
            title="Slide overview (G)"
          >
            <Grid size={13} />
          </button>
          <button
            type="button"
            className="sp-btn sp-btn-ghost min-h-[32px] !px-2 !py-1"
            onClick={toggleFullscreen}
            title="Fullscreen Keynote mode (F)"
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>
    </div>
  );
};
