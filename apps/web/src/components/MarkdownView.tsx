import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { quoteOf, type AnnotationAnchor, type AnnotationThread, type Passage, type PresenceActor } from "@atelier/shared";
import { BLOCKS, revealPassage, useArticleText } from "../lib/articleText.js";
import { useMarkdownEnhancements, useRenderedMarkdown } from "../lib/markdownEnhance.js";
import { copyText } from "../lib/clipboard.js";
import { stage, takeKeyboard } from "../lib/keyboard.js";
import { usePacedText } from "../lib/pacedText.js";
import { patchBlocks } from "../lib/patchBlocks.js";
import { holdPlace } from "../lib/places.js";
import {
  anchorAt,
  blockForLine,
  findAnchor,
  offsetWithin,
  passagesBetween,
  shiftOf,
  type ReadingAnchor,
  type ReadingPlace,
} from "../lib/readingAnchor.js";
import { handleTextClick } from "../lib/textClicks.js";
import type { Part } from "../lib/useReadingPlace.js";
import { CommentOnSelection } from "./CommentOnSelection.js";
import { MarginNotes } from "./MarginNotes.js";
import { Dialog, toast } from "./ui.js";

interface MarkdownViewProps {
  content: string;
  /** Which text that is, so that another one is shown at once. */
  source?: string;
  theme: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  presence?: PresenceActor[];
  remotePresence?: PresenceActor[];
  activeFile?: string;
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  /** The comment that somebody wants to see, until `onShown` tells whether its words are there. */
  wanted?: string | null;
  onShown?: (isThere: boolean) => void;
  /** The line to go to, until `onJumped`. */
  jumpToLine?: number | null;
  onJumped?: () => void;
  initialAnchor?: ReadingAnchor | null;
  onRegisterAnchorCapture?: (fn: (() => ReadingPlace | null) | null) => void;
  floatingHeader?: boolean;
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number, silent?: boolean) => void;
  onLocationChange?: (loc: { line?: number; section?: string }) => void;
  /** Maps asset names and `@project/` paths to URLs. Must be referentially stable. */
  resolveUrl?: (href: string) => string | null;
  /** Viewing a public share: no studio links, no editing. */
  publicMode?: boolean;
  /** Enables checkboxes; receives the toggled `- [ ]` item's index and how many were rendered. */
  onToggleTask?: (index: number, total: number) => void;
  onHeadings?: (headings: Heading[]) => void;
  /** The heading or footnote to go to. */
  part: Part | null;
  /** Somebody follows a link to a part of the document. */
  onJump: (slug: string) => void;
}

export interface Heading {
  slug: string;
  text: string;
  level: number;
}

const MAX_OUTLINE_TICKS = 32;

/** The marks in the margin: one for each heading, or for a few in a row when there are more than fit. */
function outlineTicks(headings: Heading[], current: number): Array<{ level: number; isCurrent: boolean }> {
  const count = Math.min(headings.length, MAX_OUTLINE_TICKS);
  const startOf = (tick: number) => Math.ceil((tick * headings.length) / count);
  return Array.from({ length: count }, (_, tick) => {
    const [start, end] = [startOf(tick), startOf(tick + 1)];
    return {
      level: Math.min(...headings.slice(start, end).map((h) => h.level)),
      isCurrent: current >= start && current < end,
    };
  });
}

/** Heading text with its formulas as they look, and not a second time as MathML. */
function headingText(h: HTMLElement): string {
  const clone = h.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".katex-mathml").forEach((el) => el.remove());
  return (clone.textContent ?? "").trim();
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content: newest,
  source,
  theme,
  annotateMode,
  annotations,
  presence,
  remotePresence = [],
  activeFile = "",
  pinNumbers,
  activeAnnotationId,
  wanted,
  onShown,
  jumpToLine = null,
  onJumped,
  initialAnchor = null,
  onRegisterAnchorCapture,
  floatingHeader = false,
  onPickAnchor,
  onSelectAnnotation,
  onScrollTop,
  onLocationChange,
  resolveUrl,
  publicMode = false,
  onToggleTask,
  onHeadings,
  part,
  onJump,
}) => {
  const { text: content, showNow } = usePacedText(newest, source);
  const onHeadingsRef = useRef(onHeadings);
  onHeadingsRef.current = onHeadings;
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleWrapRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const openedAtRef = useRef(Date.now());
  const lastPartNonceRef = useRef<number>(0);
  const restoredAnchorNonceRef = useRef<number>(0);
  const releaseHoldRef = useRef<(() => void) | null>(null);
  useEffect(() => takeKeyboard(scrollRef.current), []);
  const suppressChromeUntilRef = useRef<number>(0);

  const lineCount = useMemo(() => content.split("\n").length, [content]);
  const others = useMemo(
    () => remotePresence.filter((it) => !it.activeFile || !activeFile || it.activeFile === activeFile),
    [remotePresence, activeFile]
  );
  /** Below the bar when it floats over the text. */
  const readingLine = floatingHeader ? 56 : 16;
  const capture = (): ReadingPlace => {
    const scroller = scrollRef.current!;
    const ratio = Math.min(1, scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight));
    const place = anchorAt(articleWrapRef.current!, scroller.getBoundingClientRect().top + readingLine);
    return { line: 1, ...place, lines: lineCount, ratio };
  };
  /** Puts a place at the reading line, without the bar taking that for somebody's scrolling. */
  const goTo = (place: ReadingPlace, { block, line } = findAnchor(articleWrapRef.current!, place)) => {
    const scroller = scrollRef.current!;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    suppressChromeUntilRef.current = Date.now() + 450;
    scroller.scrollTop =
      block && place.ratio > 0
        ? block.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop +
          offsetWithin(block, { line, within: place.within }) -
          readingLine
        : place.ratio * max;
    onScrollTop?.(scroller.scrollTop, max, true);
  };
  /** Where somebody has scrolled to, for when everything around it changes size. */
  const placeRef = useRef<ReadingPlace | null>(null);
  const placeTimerRef = useRef(0);
  // Not later: once another view is there, nothing may measure this one any more.
  useLayoutEffect(
    () => () => {
      releaseHoldRef.current?.();
      clearTimeout(placeTimerRef.current);
    },
    []
  );
  const latest = useRef({ capture, goTo });
  latest.current = { capture, goTo };
  const lastSectionRef = useRef<string>("");
  const locTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentRef = useRef<string>(content);
  contentRef.current = content;
  const locCbRef = useRef(onLocationChange);
  locCbRef.current = onLocationChange;
  const articleText = useArticleText(articleRef);

  const html = useRenderedMarkdown(content, {
    resolveUrl,
    linkBase: publicMode ? "/s/" : "/a/",
    interactiveTasks: Boolean(onToggleTask),
  });
  // Somebody else's edit further up must not move what is being read.
  useLayoutEffect(() => {
    const scroller = scrollRef.current!;
    const article = articleRef.current!;
    const { top, bottom } = scroller.getBoundingClientRect();
    const passages = scroller.scrollTop > 0 ? passagesBetween(articleWrapRef.current!, top + (floatingHeader ? 40 : 0), bottom) : [];
    patchBlocks(article, html);
    articleText.refresh();
    const by = shiftOf(articleWrapRef.current!, passages);
    if (Math.abs(by) >= 1) {
      suppressChromeUntilRef.current = Date.now() + 450;
      scroller.scrollTop += by;
    }
    if (placeRef.current) placeRef.current = capture();
  }, [html]);
  useMarkdownEnhancements(articleWrapRef, html, theme);

  const [headings, setHeadings] = useState<Heading[]>([]);
  const [currentHeading, setCurrentHeading] = useState(0);
  const [wide, setWide] = useState(false);
  const [zoomed, setZoomed] = useState<{ src: string; alt: string } | null>(null);

  useLayoutEffect(() => {
    const root = articleWrapRef.current;
    if (!root) return;
    const next = [...root.querySelectorAll<HTMLElement>("article [data-slug]")]
      .filter((h) => h.tagName <= "H3")
      .map((h) => ({ slug: h.dataset.slug!, text: headingText(h), level: Number(h.tagName[1]) }));
    setHeadings(next);
    onHeadingsRef.current?.(next);
    for (const img of root.querySelectorAll("article img")) {
      if (!img.closest("a")) img.setAttribute("data-zoomable", "");
    }
  }, [html]);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    let width = el.clientWidth;
    const measure = () => {
      // The outline lives in the empty margin, so it only exists when there is one.
      setWide(el.clientWidth >= 940);
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      // The text wraps differently now, and what is being read must stay where it is.
      if (placeRef.current) latest.current.goTo(placeRef.current);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const trackHeading = () => {
    const root = articleWrapRef.current;
    const scroller = scrollRef.current;
    if (!root || !scroller) return;
    const edge = scroller.getBoundingClientRect().top + 90;
    let at = 0;
    [...root.querySelectorAll<HTMLElement>("article [data-slug]")]
      .filter((h) => h.tagName <= "H3")
      .forEach((h, i) => {
        if (h.getBoundingClientRect().top <= edge) at = i;
      });
    setCurrentHeading(at);
  };

  /** The outline opens at the heading somebody is at. */
  const showCurrentInOutline = () =>
    requestAnimationFrame(() => {
      const list = outlineRef.current;
      const item = list?.querySelector<HTMLElement>("[data-current='true']");
      if (item) list!.scrollTop = item.offsetTop - list!.clientHeight / 2;
    });

  useLayoutEffect(() => {
    const root = articleWrapRef.current!;
    if (!part || part.nonce === lastPartNonceRef.current) return;
    lastPartNonceRef.current = part.nonce;
    releaseHoldRef.current?.();
    const id = CSS.escape(part.slug);
    const target = root.querySelector<HTMLElement>(`[data-slug="${id}"], [id="${id}"]`);
    if (!target) return;
    target.style.scrollMarginTop = "56px";
    const show = (behavior: ScrollBehavior) => target.scrollIntoView({ behavior, block: "start" });
    if (part.isOpening) releaseHoldRef.current = holdPlace(scrollRef.current!, root, () => show("instant"));
    else show("smooth");
    target.classList.remove("is-target");
    void target.offsetWidth;
    target.classList.add("is-target");
  }, [part, html]);

  // Restore exact reading position BEFORE first paint (0 flash of top of page!) when switching from Edit/Raw -> Reading
  useLayoutEffect(() => {
    if (!initialAnchor || initialAnchor.nonce === restoredAnchorNonceRef.current) return;
    restoredAnchorNonceRef.current = initialAnchor.nonce;
    releaseHoldRef.current?.();
    placeRef.current = initialAnchor;

    const root = articleWrapRef.current!;
    let found: ReturnType<typeof findAnchor> | undefined;
    // Images, diagrams, and math settle after the first paint.
    releaseHoldRef.current = holdPlace(scrollRef.current!, root, () => {
      if (!found?.block?.isConnected) found = findAnchor(root, initialAnchor);
      latest.current.goTo(initialAnchor, found);
    });
  }, [initialAnchor, html]);

  // Register synchronous reading-place capture so toggling Reading -> Edit/Raw preserves exact passage!
  useEffect(() => {
    if (!onRegisterAnchorCapture) return;
    onRegisterAnchorCapture(() => scrollRef.current && latest.current.capture());
    return () => onRegisterAnchorCapture(null);
  }, [onRegisterAnchorCapture]);

  // Support clicking a collaborator avatar in the header (Jump / Follow) right inside Reading View!
  useEffect(() => {
    const scroller = scrollRef.current;
    const root = articleWrapRef.current;
    if (!scroller || !root || jumpToLine === null) return;
    onJumped?.();
    releaseHoldRef.current?.();

    const totalLines = Math.max(1, contentRef.current.split("\n").length);
    const ratio = Math.min(1, Math.max(0, (jumpToLine - 1) / Math.max(1, totalLines - 1)));
    const matched = blockForLine(root, jumpToLine);
    if (matched) {
      matched.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      const maxSt = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTo({ top: Math.round(ratio * maxSt), behavior: "smooth" });
    }
  }, [jumpToLine]);

  // Clean up debounced reading-section reporter
  useEffect(() => {
    return () => {
      if (locTimerRef.current) clearTimeout(locTimerRef.current);
    };
  }, []);

  // Somebody wants to see what a comment is about. A document that was opened for it shows that before anything else.
  useLayoutEffect(() => {
    const anchor = annotations.find(({ id }) => id === wanted)?.anchor;
    if (!anchor) return;
    const { quote, line } = anchor;
    const isThere = !quote || articleText.read().find(quoteOf(anchor)) !== null;
    onShown?.(isThere);
    if (!isThere) return;
    releaseHoldRef.current?.();
    const behavior = Date.now() - openedAtRef.current < 500 ? "instant" : "smooth";
    // The text takes up less room once the comments are next to it, and pictures arrive late.
    releaseHoldRef.current = holdPlace(scrollRef.current!, articleWrapRef.current!, () => {
      const text = articleText.read();
      const place = quote ? text.find(quoteOf(anchor)) : null;
      if (place) revealPassage(scrollRef.current!, text, place, behavior);
      else if (line) blockForLine(articleRef.current!, line)?.scrollIntoView({ behavior, block: "center" });
    });
  }, [wanted, annotations]);

  const pick = (type: "text" | "element", passage: Passage | null) => {
    if (passage) onPickAnchor?.({ type, ...articleText.read().anchorAt(passage), filePath: activeFile || undefined });
  };

  const handleContentClick = (e: React.MouseEvent<HTMLDivElement>): boolean => {
    const target = e.target as HTMLElement;

    const task = target.closest<HTMLInputElement>("input.md-task");
    if (task && onToggleTask) {
      // The document is the source of truth: it re-renders checked once the edit lands.
      e.preventDefault();
      showNow();
      onToggleTask(Number(task.dataset.task), articleWrapRef.current!.querySelectorAll("input.md-task").length);
      return true;
    }

    const onJumpTo = (slug: string, isAnchor: boolean) => {
      onJump(slug);
      if (isAnchor) void copyText(location.href).then((ok) => ok && toast("Copied link to this section"));
    };
    if (handleTextClick(e, { isPublic: publicMode, onJump: onJumpTo })) return true;

    const img = target.closest<HTMLImageElement>("img[data-zoomable]");
    if (img) {
      setZoomed({ src: img.src, alt: img.alt });
      return true;
    }
    return false;
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode && handleContentClick(e)) return;
    if (!annotateMode || !onPickAnchor || !articleWrapRef.current) return;
    // Never clobber an active drag text selection
    if (window.getSelection()?.toString().trim()) return;
    const target = e.target as Element;
    const block = articleRef.current!.contains(target) && target.closest(BLOCKS);
    if (!block) return;
    e.preventDefault();
    const passage = articleText.read().passageAt(target);
    if (passage) return pick("element", passage);
    // A picture without a name.
    const line = Number(block.closest<HTMLElement>("[data-line]")?.dataset.line);
    if (line) onPickAnchor({ type: "element", selector: block.tagName.toLowerCase(), line, filePath: activeFile || undefined });
  };

  return (
    <div
      {...stage}
      ref={scrollRef}
      tabIndex={-1}
      onScroll={(e) => {
        const el = e.currentTarget;
        const isSilent = Date.now() < suppressChromeUntilRef.current;
        if (!isSilent) placeTimerRef.current ||= window.setTimeout(() => {
          placeTimerRef.current = 0;
          placeRef.current = latest.current.capture();
        }, 100);
        if (wide && headings.length >= 3) trackHeading();
        onScrollTop?.(el.scrollTop, Math.max(0, el.scrollHeight - el.clientHeight), isSilent);
        if (locCbRef.current) {
          if (locTimerRef.current) clearTimeout(locTimerRef.current);
          locTimerRef.current = setTimeout(() => {
            const root = articleWrapRef.current;
            const scroller = scrollRef.current;
            if (!root || !scroller) return;
            const topEdge = scroller.getBoundingClientRect().top + 90;
            const headings = root.querySelectorAll<HTMLElement>("article h1, article h2, article h3");
            let current = "";
            let line = 1;
            for (const h of headings) {
              if (h.getBoundingClientRect().top <= topEdge) {
                current = headingText(h).slice(0, 80);
                line = Number(h.dataset.line) || line;
              } else {
                break;
              }
            }
            if (current && current !== lastSectionRef.current) {
              lastSectionRef.current = current;
              locCbRef.current?.({ line, section: current });
            }
          }, 350);
        }
      }}
      className={`relative w-full h-full overflow-y-auto overflow-x-hidden bg-[var(--bg)] outline-none ${
        annotateMode ? "cursor-crosshair select-text" : ""
      }`}
    >
      {/* Relative wrapper around full article height */}
      <div ref={articleWrapRef} onClick={handleClick} className="relative min-h-full">
        {onPickAnchor && (
          <CommentOnSelection
            articleRef={articleRef}
            scrollRef={scrollRef}
            covered={floatingHeader ? 44 : 0}
            onPick={(range) => pick("text", articleText.read().passageOf(range))}
          />
        )}

        {wide && headings.length >= 3 && (
          <nav className="md-outline" aria-label="Outline">
            <div className="md-outline-inner" onPointerEnter={showCurrentInOutline}>
              <div
                className="md-outline-ticks"
                tabIndex={0}
                role="button"
                aria-label="Show outline"
                onFocus={showCurrentInOutline}
              >
                {outlineTicks(headings, currentHeading).map((t, i) => (
                  <span key={i} data-current={t.isCurrent} style={{ width: 20 - t.level * 4 }} />
                ))}
              </div>
              <div ref={outlineRef} className="md-outline-list">
                {headings.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    data-current={i === currentHeading}
                    onClick={(e) => {
                      e.stopPropagation();
                      onJump(h.slug);
                    }}
                    style={{ paddingLeft: h.level * 12 }}
                    className="md-outline-item"
                  >
                    {h.text}
                  </button>
                ))}
              </div>
            </div>
          </nav>
        )}

        <article ref={articleRef} className={`swiss-prose ${floatingHeader ? "swiss-prose-floating" : ""}`} />
        <MarginNotes
          articleRef={articleRef}
          articleText={articleText}
          theme={theme}
          annotations={annotations}
          pinNumbers={pinNumbers}
          activeAnnotationId={activeAnnotationId}
          presence={presence}
          others={others}
          onSelectAnnotation={onSelectAnnotation}
        />
      </div>
      {zoomed && (
        <Dialog label={zoomed.alt || "Image"} onClose={() => setZoomed(null)} className="sm:!w-auto sm:max-w-[94vw]">
          <img
            src={zoomed.src}
            alt={zoomed.alt}
            onClick={() => setZoomed(null)}
            className="block mx-auto max-w-full max-h-[90dvh] object-contain cursor-zoom-out"
          />
        </Dialog>
      )}
    </div>
  );
};
