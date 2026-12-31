import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronLeft, ChevronRight, Grid, Maximize2, Minimize2 } from "lucide-react";
import {
  quoteOf,
  slidesOf,
  type AnnotationAnchor,
  type AnnotationThread,
  type Passage,
  type PresenceActor,
  type Slide,
} from "@atelier/shared";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";
import { revealPassage, useArticleText } from "../lib/articleText.js";
import { keyName, stage } from "../lib/keyboard.js";
import { renderSafeMarkdown, type MarkdownOptions } from "../lib/markdown.js";
import { useMarkdownEnhancements, useRenderedMarkdown } from "../lib/markdownEnhance.js";
import { patchBlocks } from "../lib/patchBlocks.js";
import { handleTextClick } from "../lib/textClicks.js";
import { useFullscreen } from "../lib/useFullscreen.js";
import { partInAddress } from "../lib/useReadingPlace.js";
import { CommentOnSelection } from "./CommentOnSelection.js";
import { MarginNotes } from "./MarginNotes.js";
import { isDialogOpen } from "./ui.js";

interface DeckViewProps {
  markdown: string;
  theme?: "light" | "dark";
  annotateMode?: boolean;
  /** Each with the slide that it is on now. */
  annotations?: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  /** The comment that somebody wants to see, until `onShown` tells whether its words are there. */
  wanted?: string | null;
  onShown?: (isThere: boolean) => void;
  /** Everybody who is here, for the colours of their comments. */
  presence?: PresenceActor[];
  /** Undefined until somebody has been to one. */
  slideIndex: number | undefined;
  onSlideChange: (idx: number) => void;
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  /** Maps asset names and `@project/` paths to URLs. Must be referentially stable. */
  resolveUrl?: (href: string) => string | null;
  /** Viewing a public share: links don't lead into the studio. */
  publicMode?: boolean;
}

const EMPTY_DECK: Slide = { text: "# Empty Deck\n\nSeparate slides with `---`.", line: 1 };
const NO_COMMENTS: AnnotationThread[] = [];
const NOBODY: PresenceActor[] = [];
/** How far a finger has to go for the next slide. */
const SWIPE_PX = 45;

interface SlideProps {
  theme: "light" | "dark";
  options: MarkdownOptions;
}

const SlideHtml: React.FC<SlideProps & { text: string; className: string }> = ({ text, theme, options, className }) => {
  const ref = useRef<HTMLDivElement>(null);
  const html = useRenderedMarkdown(text, options);
  useMarkdownEnhancements(ref, html, theme);
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
};

/** All slides, one to a sheet. A browser that prints doesn't wait for pictures, diagrams and formulas, so they are here before. */
const SlidesOnPaper: React.FC<SlideProps & { slides: Slide[] }> = ({ slides, ...props }) => {
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => {
    const mount = () => flushSync(() => setIsMounted(true));
    const timer = setTimeout(mount, 1_500);
    window.addEventListener("beforeprint", mount);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("beforeprint", mount);
    };
  }, []);
  return (
    <div className="print-only">
      {isMounted && slides.map(({ text }, i) => <SlideHtml key={i} text={text} {...props} className="swiss-prose print-slide" />)}
    </div>
  );
};

/** Whether a finger moves something to the side there, such as a wide table. */
function scrollsAside(target: Element, stage: Element): boolean {
  for (let el: Element | null = target; el && el !== stage; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

export const DeckView: React.FC<DeckViewProps> = ({
  markdown,
  theme = "light",
  annotateMode = false,
  annotations = NO_COMMENTS,
  pinNumbers,
  activeAnnotationId,
  wanted,
  onShown,
  presence,
  slideIndex,
  onSlideChange,
  onPickAnchor,
  onSelectAnnotation,
  resolveUrl,
  publicMode = false,
}) => {
  const outerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const currentCardRef = useRef<HTMLButtonElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [gridOpen, setGridOpen] = useState(false);
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(() => outerRef.current);

  const slides = useMemo(() => {
    const all = slidesOf(markdown);
    return all.length > 0 ? all : [EMPTY_DECK];
  }, [markdown]);
  /** The slide with a heading, or -1. */
  const slideWith = (slug: string) =>
    slug ? slides.findIndex(({ text }) => renderSafeMarkdown(text).includes(` data-slug="${slug}"`)) : -1;
  const opening = useMemo(() => Math.max(0, slideWith(partInAddress())), [slides]);
  const index = Math.min(Math.max(0, slideIndex ?? opening), slides.length - 1);
  const goTo = (to: number) => onSlideChange(Math.min(Math.max(0, to), slides.length - 1));

  const { text, line } = slides[index]!;
  const options: MarkdownOptions = { resolveUrl, linkBase: publicMode ? "/s/" : "/a/" };
  const html = useRenderedMarkdown(text, { ...options, firstLine: line });
  const articleText = useArticleText(articleRef);
  useLayoutEffect(() => {
    patchBlocks(articleRef.current!, html);
    articleText.refresh();
  }, [html]);
  useMarkdownEnhancements(articleRef, html, theme);
  useLayoutEffect(() => {
    stageRef.current!.scrollTop = 0;
  }, [index]);
  useLayoutEffect(() => {
    currentCardRef.current?.scrollIntoView({ block: "nearest" });
  }, [gridOpen, index]);

  // Somebody wants to see what a comment is about.
  useEffect(() => {
    const anchor = annotations.find(({ id }) => id === wanted)?.anchor;
    if (!anchor) return;
    const to = Math.min(anchor.slideIndex ?? index, slides.length - 1);
    if (to !== index) return onSlideChange(to);
    if (gridOpen) return setGridOpen(false);
    const isAboutWords = anchor.type !== "point" && anchor.quote !== undefined;
    const place = isAboutWords ? articleText.read().find(quoteOf(anchor)) : null;
    onShown?.(place !== null || !isAboutWords);
    if (place) revealPassage(stageRef.current!, articleText.read(), place, "smooth");
  }, [wanted, annotations, index, gridOpen]);

  /** Shows more of a slide that is taller than the screen, or else the next one. */
  const goOn = (direction: 1 | -1) => {
    const { scrollTop, scrollHeight, clientHeight } = stageRef.current!;
    const rest = direction > 0 ? scrollHeight - clientHeight - scrollTop : scrollTop;
    if (rest < 4) goTo(index + direction);
    else stageRef.current!.scrollBy({ top: direction * clientHeight * 0.85, behavior: "smooth" });
  };

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    if (e.metaKey || e.ctrlKey || e.altKey || isDialogOpen()) return;
    const isSpace = e.key === " " && !target?.closest("a, button, summary");

    if (e.key === "Escape" && gridOpen) setGridOpen(false);
    // With Shift, these change what is selected.
    else if (e.key === "ArrowRight" && !e.shiftKey) goTo(index + 1);
    else if (e.key === "ArrowLeft" && !e.shiftKey) goTo(index - 1);
    else if (e.key === "PageDown" || (isSpace && !e.shiftKey)) goOn(1);
    else if (e.key === "PageUp" || isSpace) goOn(-1);
    else if (e.key === "Home") goTo(0);
    else if (e.key === "End") goTo(slides.length - 1);
    else if (keyName(e) === "g") setGridOpen(!gridOpen);
    else if (keyName(e) === "f") toggleFullscreen?.();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const pick = (anchor: AnnotationAnchor) => {
    // What somebody writes about it is not a part of the slide.
    if (document.fullscreenElement) void document.exitFullscreen();
    onPickAnchor?.(anchor);
  };
  const pickPassage = (type: AnnotationAnchor["type"], passage: Passage, at?: { xPct: number; yPct: number }) => {
    const { near = 0, ...place } = articleText.read().anchorAt(passage);
    pick({ type, slideIndex: index, ...place, near: (index + near) / slides.length, ...at });
  };

  const showPart = (slug: string) => {
    const id = CSS.escape(slug);
    const part = articleRef.current!.querySelector(`[data-slug="${id}"], [id="${id}"]`);
    if (part) return part.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const to = slideWith(slug);
    if (to >= 0) onSlideChange(to);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode) return void handleTextClick(e, { isPublic: publicMode, onJump: showPart });
    e.preventDefault();
    if (window.getSelection()?.toString().trim()) return;
    const passage = articleText.read().passageAt(e.target as Element);
    if (passage) return pickPassage("element", passage);
    // There are no words there, so it is about the place. The first line tells which slide that is, once others are put in before it.
    const box = contentRef.current!.getBoundingClientRect();
    const percent = (at: number, size: number) => Math.min(98, Math.max(2, Math.round((at / Math.max(1, size)) * 1000) / 10));
    const at = { xPct: percent(e.clientX - box.left, box.width), yPct: percent(e.clientY - box.top, box.height) };
    const [title = ""] = articleText.read().text.split("\n", 1);
    if (title) pickPassage("point", { from: 0, to: title.length }, at);
    else pick({ type: "point", slideIndex: index, ...at });
  };

  const comments = useMemo(
    () => (isFullscreen ? NO_COMMENTS : annotations.filter(({ anchor }) => (anchor.slideIndex ?? 0) === index)),
    [annotations, index, isFullscreen]
  );
  const isOnPlace = ({ anchor }: AnnotationThread) => anchor.type === "point";
  const notes = useMemo(() => comments.filter((it) => !isOnPlace(it)), [comments]);
  /** Those that are about a place on the slide, or about words that are gone. */
  const pins = useMemo(
    () =>
      comments.filter((it) => {
        if (it.status !== "open" || it.anchor.xPct === undefined || it.anchor.yPct === undefined) return false;
        return isOnPlace(it) || (articleText.version > 0 && !articleText.read().find(quoteOf(it.anchor)));
      }),
    [comments, articleText.version]
  );

  const progressPct = ((index + 1) / slides.length) * 100;

  return (
    <>
      <SlidesOnPaper slides={slides} theme={theme} options={options} />
      <div
        ref={outerRef}
        data-noprint
        className="relative w-full h-full flex flex-col bg-[var(--bg)]"
        onTouchStart={({ touches }) => {
          const [finger, isPinch] = [touches[0]!, touches.length > 1];
          touchStart.current = isPinch ? null : { x: finger.clientX, y: finger.clientY };
        }}
        onTouchEnd={(e) => {
          const [start, end] = [touchStart.current, e.changedTouches[0]!];
          touchStart.current = null;
          if (!start || annotateMode || window.getSelection()?.toString()) return;
          const [dx, dy] = [end.clientX - start.x, end.clientY - start.y];
          const isSwipe = Math.abs(dx) > SWIPE_PX && Math.abs(dx) > 2 * Math.abs(dy);
          if (isSwipe && !scrollsAside(e.target as Element, stageRef.current!)) goTo(index + (dx < 0 ? 1 : -1));
        }}
      >
        {gridOpen && (
          <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 bg-[var(--bg-subtle)]">
            {slides.map((it, i) => (
              <button
                key={i}
                ref={i === index ? currentCardRef : undefined}
                type="button"
                onClick={() => {
                  onSlideChange(i);
                  setGridOpen(false);
                }}
                className={`text-left p-5 bg-[var(--bg)] border cursor-pointer flex flex-col justify-between min-h-[160px] ${
                  i === index ? "border-[var(--fg)] ring-1 ring-[var(--fg)]" : "border-[var(--border)]"
                }`}
              >
                <div className="mono text-[11px] text-[var(--fg-muted)] mb-2">SLIDE {String(i + 1).padStart(2, "0")}</div>
                <SlideHtml text={it.text} theme={theme} options={options} className="text-xs line-clamp-5 text-[var(--fg)]" />
              </button>
            ))}
          </div>
        )}
        <div
          {...stage}
          ref={stageRef}
          tabIndex={-1}
          onClick={handleClick}
          className={`relative flex-1 overflow-y-auto flex-col outline-none ${gridOpen ? "hidden" : "flex"} ${
            annotateMode ? "cursor-crosshair" : ""
          }`}
        >
          {/* With my-auto, a slide that is too tall for the screen begins at its top. */}
          <div className="relative w-full my-auto px-6 sm:px-16 py-8">
            <div ref={contentRef} className="relative max-w-3xl mx-auto">
              <div className="mono text-[11px] uppercase tracking-widest text-[var(--fg-muted)] mb-4 select-none">
                SLIDE {String(index + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
              </div>
              <article
                ref={articleRef}
                className="swiss-prose is-slide !p-0 !max-w-none [&_h1]:!text-3xl sm:[&_h1]:!text-5xl [&_h1]:!border-0 [&_h1]:!pb-0 [&_h2]:!text-2xl sm:[&_h2]:!text-3xl [&_p]:!text-base sm:[&_p]:!text-lg [&_li]:!text-base sm:[&_li]:!text-lg"
              />
              {onPickAnchor && (
                <CommentOnSelection
                  articleRef={articleRef}
                  scrollRef={stageRef}
                  onPick={(range) => {
                    const passage = articleText.read().passageOf(range);
                    if (passage) pickPassage("text", passage);
                  }}
                />
              )}
              {pins.map(({ id, authorLabel, authorType, body, anchor }) => (
                <button
                  key={id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation?.(id);
                  }}
                  title={`${authorLabel}: ${body}`}
                  style={{
                    left: `${anchor.xPct}%`,
                    top: `${anchor.yPct}%`,
                    ["--pin-color" as string]: colorForAuthor(authorLabel, authorType, presence),
                  }}
                  className={`group absolute -translate-x-1/2 -translate-y-1/2 obs-spatial-pin ${
                    id === activeAnnotationId ? "is-active" : ""
                  }`}
                >
                  <span className="obs-spatial-pin-dot">{pinNumbers?.get(id) ?? "·"}</span>
                  <span className="obs-spatial-pin-who">{shortActorLabel(authorLabel)}</span>
                </button>
              ))}
            </div>
            <MarginNotes
              articleRef={articleRef}
              articleText={articleText}
              theme={theme}
              annotations={notes}
              pinNumbers={pinNumbers}
              activeAnnotationId={activeAnnotationId}
              presence={presence}
              others={NOBODY}
              onSelectAnnotation={onSelectAnnotation}
            />
          </div>
        </div>

        {/* 1px Keynote progress hairline */}
        <div className="h-[2px] w-full bg-[var(--border-subtle)] shrink-0">
          <div
            className="h-full bg-[var(--fg)] transition-all duration-150"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Minimal bottom hairline control bar */}
        <div className="h-10 px-3 select-none border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="sp-btn sp-btn-ghost min-h-[32px] min-w-[32px] !px-2 !py-1"
              disabled={index === 0}
              onClick={() => goTo(index - 1)}
              aria-label="Previous slide"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              className="sp-btn sp-btn-ghost min-h-[32px] min-w-[32px] !px-2 !py-1"
              disabled={index === slides.length - 1}
              onClick={() => goTo(index + 1)}
              aria-label="Next slide"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <span className="mono text-[11px] text-[var(--fg-muted)]">
            {String(index + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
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
            {toggleFullscreen && (
              <button
                type="button"
                className="sp-btn sp-btn-ghost min-h-[32px] !px-2 !py-1"
                onClick={toggleFullscreen}
                title="Fullscreen Keynote mode (F)"
              >
                {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
};
