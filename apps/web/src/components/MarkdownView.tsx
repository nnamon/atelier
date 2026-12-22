import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AnnotationAnchor, AnnotationThread, PresenceActor } from "@atelier/shared";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";
import { useMarkdownEnhancements, useRenderedMarkdown } from "../lib/markdownEnhance.js";
import { copyText } from "../lib/clipboard.js";
import { navigate } from "../lib/nav.js";
import { Dialog, toast } from "./ui.js";
import {
  anchorAt,
  blockForLine,
  offsetWithin,
  type ReadingAnchor,
} from "../lib/readingAnchor.js";

interface MarkdownViewProps {
  content: string;
  theme: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  presence?: PresenceActor[];
  remotePresence?: PresenceActor[];
  activeFile?: string;
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  focusNonce?: number;
  jumpToLine?: { line: number; nonce: number } | null;
  initialAnchor?: ReadingAnchor | null;
  onRegisterAnchorCapture?: (fn: (() => Omit<ReadingAnchor, "nonce"> | null) | null) => void;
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
  jumpToHeading?: { slug: string; nonce: number } | null;
}

export interface Heading {
  slug: string;
  text: string;
  level: number;
}

/** Memoized so React never rewrites innerHTML (and with it highlighting and pins) on unrelated renders. */
const Article = React.memo<{ html: string; floating: boolean }>(({ html, floating }) => (
  <article
    className={`swiss-prose ${floating ? "swiss-prose-floating" : ""}`}
    dangerouslySetInnerHTML={{ __html: html }}
  />
));

/** Heading text without the comment and presence pills other effects append to it. */
function headingText(h: HTMLElement): string {
  const clone = h.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-atelier-pin], [data-md-presence-pill], .katex-mathml").forEach((el) => el.remove());
  return (clone.textContent ?? "").trim();
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  theme,
  annotateMode,
  annotations,
  presence,
  remotePresence = [],
  activeFile = "",
  pinNumbers,
  activeAnnotationId,
  focusNonce = 0,
  jumpToLine = null,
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
  jumpToHeading = null,
}) => {
  const onHeadingsRef = useRef(onHeadings);
  onHeadingsRef.current = onHeadings;
  const hashDone = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleWrapRef = useRef<HTMLDivElement>(null);
  const lastFocusNonceRef = useRef<number>(0);
  const lastJumpNonceRef = useRef<number>(0);
  const restoredAnchorNonceRef = useRef<number>(0);
  const releaseHoldRef = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseHoldRef.current?.(), []);
  const suppressChromeUntilRef = useRef<number>(0);
  const lastSectionRef = useRef<string>("");
  const locTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const annotationsRef = useRef<AnnotationThread[]>(annotations);
  annotationsRef.current = annotations;
  const contentRef = useRef<string>(content);
  contentRef.current = content;
  const selectAnnRef = useRef(onSelectAnnotation);
  selectAnnRef.current = onSelectAnnotation;
  const locCbRef = useRef(onLocationChange);
  locCbRef.current = onLocationChange;
  const [selectionBtn, setSelectionBtn] = useState<{
    top: number;
    left: number;
    quote: string;
  } | null>(null);

  const html = useRenderedMarkdown(content, {
    resolveUrl,
    linkBase: publicMode ? "/s/" : "/a/",
    interactiveTasks: Boolean(onToggleTask),
  });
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

  // The outline lives in the empty margin, so it only exists when there is one.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setWide(el.clientWidth >= 940);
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

  const scrollToTarget = (hash: string, smooth = true): boolean => {
    const root = articleWrapRef.current;
    if (!root || !hash) return false;
    const target =
      root.querySelector<HTMLElement>(`[data-slug="${CSS.escape(hash)}"]`) ??
      root.querySelector<HTMLElement>(`[id="${CSS.escape(hash)}"]`);
    if (!target) return false;
    target.style.scrollMarginTop = "56px";
    target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    target.classList.remove("is-target");
    void target.offsetWidth;
    target.classList.add("is-target");
    return true;
  };

  // Deep links: `/a/slug#heading` opens at that heading, once.
  useLayoutEffect(() => {
    if (hashDone.current || !location.hash) return;
    let hash = location.hash.slice(1);
    try {
      hash = decodeURIComponent(hash);
    } catch {
      // Keep it as written.
    }
    hashDone.current = scrollToTarget(hash, false);
  }, [html]);

  useEffect(() => {
    if (jumpToHeading) scrollToTarget(jumpToHeading.slug);
  }, [jumpToHeading]);

  // Attach non-blocking inline author pills & subtle block highlights directly on annotated passages
  useEffect(() => {
    const root = articleWrapRef.current;
    if (!root) return;

    // Clean previous inline pills and highlights before applying current set
    root.querySelectorAll("[data-md-inline-pill='1']").forEach((el) => el.remove());
    root.querySelectorAll<HTMLElement>("[data-md-ann-block='1']").forEach((el) => {
      el.removeAttribute("data-md-ann-block");
      el.style.removeProperty("--pin-color");
      el.classList.remove("md-ann-block", "is-active");
    });

    const open = annotations.filter((a) => a.status === "open");
    if (open.length === 0) return;

    const blocks = Array.from(
      root.querySelectorAll<HTMLElement>(
        "article p, article li, article h1, article h2, article h3, article h4, article blockquote, article pre, article td"
      )
    );

    let fallbackIdx = 1;
    for (const ann of open) {
      const pinNum = pinNumbers?.get(ann.id) ?? fallbackIdx++;
      if (!ann.anchor.quote || ann.anchor.quote.trim().length < 3) continue;
      const needle = ann.anchor.quote.trim().toLowerCase().slice(0, 60);
      const shortNeedle = needle.length > 24 ? needle.slice(0, 24) : needle;
      const matched =
        blocks.find((b) => (b.textContent ?? "").toLowerCase().includes(needle)) ??
        blocks.find((b) => (b.textContent ?? "").toLowerCase().includes(shortNeedle));
      if (!matched) continue;

      const color = colorForAuthor(ann.authorLabel, ann.authorType, presence);
      const active = ann.id === activeAnnotationId;
      matched.setAttribute("data-md-ann-block", "1");
      matched.classList.add("md-ann-block");
      if (active) matched.classList.add("is-active");
      matched.style.setProperty("--pin-color", color);

      const pill = document.createElement("button");
      pill.type = "button";
      pill.dataset.mdInlinePill = "1";
      pill.dataset.atelierPin = "1";
      pill.dataset.annId = ann.id;
      pill.className = `obs-ann-pill${active ? " is-active" : ""}`;
      pill.style.setProperty("--pin-color", color);
      pill.title = `${ann.authorLabel}: ${ann.body.slice(0, 140)}`;

      const dot = document.createElement("span");
      dot.className = "obs-ann-pill-dot";
      dot.textContent = String(pinNum);

      const who = document.createElement("span");
      who.className = "obs-ann-pill-who";
      who.textContent =
        ann.replies.length > 0
          ? `${shortActorLabel(ann.authorLabel)} +${ann.replies.length}`
          : shortActorLabel(ann.authorLabel);

      pill.append(dot, who);
      pill.addEventListener("click", (ev) => {
        ev.stopPropagation();
        selectAnnRef.current?.(ann.id);
      });
      matched.appendChild(pill);
    }
  }, [html, annotations, pinNumbers, activeAnnotationId, presence]);

  // Restore exact reading position BEFORE first paint (0 flash of top of page!) when switching from Edit/Raw -> Reading
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const root = articleWrapRef.current;
    if (!scroller || !root || !initialAnchor) return;
    if (initialAnchor.nonce <= 0 || initialAnchor.nonce === restoredAnchorNonceRef.current) return;
    restoredAnchorNonceRef.current = initialAnchor.nonce;
    releaseHoldRef.current?.();

    const place = () => {
      const block = blockForLine(root, initialAnchor.line);
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      suppressChromeUntilRef.current = Date.now() + 450;
      scroller.scrollTop = block
        ? block.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop +
          offsetWithin(block, initialAnchor) -
          (floatingHeader ? 56 : 16)
        : initialAnchor.ratio * max;
      onScrollTop?.(scroller.scrollTop, max, true);
    };
    place();

    // Images, diagrams, and math settle after the first paint: hold the line until they do, or until you scroll.
    const observer = new ResizeObserver(place);
    observer.observe(root);
    const release = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ["wheel", "touchstart", "pointerdown"]) scroller.removeEventListener(type, release);
      window.removeEventListener("keydown", release);
      releaseHoldRef.current = null;
    };
    const timer = setTimeout(release, 1500);
    for (const type of ["wheel", "touchstart", "pointerdown"]) scroller.addEventListener(type, release, { passive: true });
    window.addEventListener("keydown", release);
    releaseHoldRef.current = release;
  }, [initialAnchor, html, floatingHeader, onScrollTop]);

  // Register synchronous reading-place capture so toggling Reading -> Edit/Raw preserves exact passage!
  useEffect(() => {
    if (!onRegisterAnchorCapture) return;
    onRegisterAnchorCapture(() => {
      const scroller = scrollRef.current;
      const root = articleWrapRef.current;
      if (!scroller || !root) return null;
      const maxSt = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      const ratio = Math.min(1, Math.max(0, scroller.scrollTop / maxSt));
      const at = anchorAt(root, scroller.getBoundingClientRect().top + (floatingHeader ? 56 : 16));
      return { line: 1, ...at, ratio };
    });
    return () => onRegisterAnchorCapture(null);
  }, [onRegisterAnchorCapture, floatingHeader]);

  // Support clicking a collaborator avatar in the header (Jump / Follow) right inside Reading View!
  useEffect(() => {
    const scroller = scrollRef.current;
    const root = articleWrapRef.current;
    if (!scroller || !root || !jumpToLine || jumpToLine.nonce === lastJumpNonceRef.current) return;
    lastJumpNonceRef.current = jumpToLine.nonce;

    const totalLines = Math.max(1, contentRef.current.split("\n").length);
    const ratio = Math.min(1, Math.max(0, (jumpToLine.line - 1) / Math.max(1, totalLines - 1)));
    const matched = blockForLine(root, jumpToLine.line);
    if (matched) {
      matched.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      const maxSt = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTo({ top: Math.round(ratio * maxSt), behavior: "smooth" });
    }
  }, [jumpToLine]);

  // Attach live collaborator presence pills + colored accents directly inside Reading View (parity with Live Edit!)
  useEffect(() => {
    const root = articleWrapRef.current;
    const scroller = scrollRef.current;
    if (!root || !scroller) return;

    root.querySelectorAll("[data-md-presence-pill='1']").forEach((el) => el.remove());
    root.querySelectorAll<HTMLElement>("[data-md-presence-block='1']").forEach((el) => {
      el.removeAttribute("data-md-presence-block");
      el.style.removeProperty("--actor-color");
      el.classList.remove("md-presence-block");
    });

    if (remotePresence.length === 0) return;

    const headings = Array.from(
      root.querySelectorAll<HTMLElement>("article h1, article h2, article h3, article h4")
    );
    for (const actor of remotePresence) {
      if (actor.activeFile && activeFile && actor.activeFile !== activeFile) continue;

      let matched: HTMLElement | null = null;
      if (actor.activeLine && actor.activeLine >= 1) {
        matched = blockForLine(root, actor.activeLine);
      }
      if (!matched && actor.activeSection) {
        const secLower = actor.activeSection.trim().toLowerCase();
        matched =
          headings.find((h) => (h.textContent ?? "").trim().toLowerCase().includes(secLower)) ?? null;
      }
      if (!matched) continue;

      const color =
        actor.color && /^#[0-9a-fA-F]{6}$/.test(actor.color)
          ? actor.color
          : actor.actorType === "agent"
            ? "#16A34A"
            : "#2563EB";

      matched.setAttribute("data-md-presence-block", "1");
      matched.classList.add("md-presence-block");
      matched.style.setProperty("--actor-color", color);

      const pill = document.createElement("span");
      pill.dataset.mdPresencePill = "1";
      pill.className = `obs-presence-pill${actor.actorType === "agent" ? " is-agent" : ""}`;
      pill.style.setProperty("--actor-color", color);
      pill.title = `${actor.label}${actor.status ? ` — ${actor.status}` : ""}`;

      const dot = document.createElement("span");
      dot.className = "obs-presence-dot";
      const txt = document.createElement("span");
      txt.textContent = shortActorLabel(actor.label);
      pill.append(dot, txt);
      matched.appendChild(pill);
    }
  }, [html, remotePresence, activeFile]);

  // Clean up debounced reading-section reporter
  useEffect(() => {
    return () => {
      if (locTimerRef.current) clearTimeout(locTimerRef.current);
    };
  }, []);

  // Highlight & scroll to anchored passage ONLY on explicit thread clicks (focusNonce increments)
  useEffect(() => {
    const root = articleWrapRef.current;
    if (!root || !activeAnnotationId || focusNonce <= 0 || focusNonce === lastFocusNonceRef.current) {
      return;
    }
    lastFocusNonceRef.current = focusNonce;
    const ann = annotationsRef.current.find((a) => a.id === activeAnnotationId);
    if (!ann?.anchor.quote) return;
    const needle = ann.anchor.quote.toLowerCase().slice(0, 60);
    const blocks = root.querySelectorAll<HTMLElement>(
      "p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre"
    );
    for (const block of blocks) {
      if ((block.textContent ?? "").toLowerCase().includes(needle)) {
        block.scrollIntoView({ behavior: "smooth", block: "center" });
        block.style.outline = "2px solid var(--live)";
        block.style.outlineOffset = "4px";
        const t = setTimeout(() => {
          block.style.outline = "";
          block.style.outlineOffset = "";
        }, 2200);
        return () => clearTimeout(t);
      }
    }
  }, [activeAnnotationId, focusNonce]);

  // Support both desktop mouse selection AND mobile touch text selection via selectionchange
  useEffect(() => {
    if (!onPickAnchor) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const updateSelectionBtn = () => {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : "";
      const wrap = articleWrapRef.current;
      if (!text || text.length < 2 || !wrap || !sel || sel.rangeCount === 0) {
        setSelectionBtn(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!wrap.contains(range.commonAncestorContainer)) {
        setSelectionBtn(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      setSelectionBtn({
        top: Math.max(8, rect.top - wrapRect.top - 36),
        left: Math.min(Math.max(8, wrapRect.width - 150), Math.max(8, rect.left - wrapRect.left)),
        quote: text.slice(0, 220),
      });
    };

    const onSelChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(updateSelectionBtn, 120);
    };
    document.addEventListener("selectionchange", onSelChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelChange);
    };
  }, [onPickAnchor]);

  const handleContentClick = (e: React.MouseEvent<HTMLDivElement>): boolean => {
    const target = e.target as HTMLElement;

    const task = target.closest<HTMLInputElement>("input.md-task");
    if (task && onToggleTask) {
      // The document is the source of truth: it re-renders checked once the edit lands.
      e.preventDefault();
      onToggleTask(Number(task.dataset.task), articleWrapRef.current!.querySelectorAll("input.md-task").length);
      return true;
    }

    const copy = target.closest(".md-copy");
    if (copy) {
      const code = copy.closest(".md-code")?.querySelector("code")?.textContent ?? "";
      copyText(code.replace(/\n$/, "")).then((ok) =>
        toast(ok ? "Copied code" : "Your browser blocked the clipboard", { error: !ok })
      );
      return true;
    }

    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (link) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return true;
      const href = link.getAttribute("href")!;
      if (href.startsWith("#")) {
        e.preventDefault();
        const slug = decodeURIComponent(href.slice(1));
        scrollToTarget(slug);
        if (link.classList.contains("md-anchor")) {
          const url = new URL(location.href);
          url.hash = slug;
          history.replaceState(history.state, "", url);
          copyText(url.href).then((ok) => ok && toast("Copied link to this section"));
        }
        return true;
      }
      const url = new URL(link.href, location.href);
      if (!publicMode && url.origin === location.origin && /^\/[ap]\//.test(url.pathname) && link.target !== "_blank") {
        e.preventDefault();
        navigate(url.pathname + url.search + url.hash);
      }
      return true;
    }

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
    const target = e.target as HTMLElement;
    if (target.closest("[data-atelier-pin]")) return;
    const block = target.closest(
      "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, tr"
    ) as HTMLElement | null;
    if (!block) return;
    e.preventDefault();

    const quote = (block.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 180);
    const wrapRect = articleWrapRef.current.getBoundingClientRect();
    const xPct = Math.round(((e.clientX - wrapRect.left) / Math.max(1, wrapRect.width)) * 1000) / 10;
    const yPct = Math.round(((e.clientY - wrapRect.top) / Math.max(1, wrapRect.height)) * 1000) / 10;

    onPickAnchor({
      type: "element",
      selector: block.tagName.toLowerCase(),
      quote: quote || undefined,
      xPct: Math.min(98, Math.max(2, xPct)),
      yPct: Math.min(98, Math.max(1, yPct)),
    });
  };

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        const isSilent = Date.now() < suppressChromeUntilRef.current;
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
      className={`relative w-full h-full overflow-y-auto overflow-x-hidden bg-[var(--bg)] ${
        annotateMode ? "cursor-crosshair select-text" : ""
      }`}
    >
      {/* Relative wrapper around full article height */}
      <div ref={articleWrapRef} onClick={handleClick} className="relative min-h-full">
        {selectionBtn && onPickAnchor && (
          <button
            type="button"
            data-atelier-pin="1"
            onMouseDown={(e) => {
              e.preventDefault();
              const wrap = articleWrapRef.current;
              const yPct = wrap
                ? Math.round(((selectionBtn.top + 36) / Math.max(1, wrap.getBoundingClientRect().height)) * 1000) / 10
                : undefined;
              onPickAnchor({
                type: "text",
                quote: selectionBtn.quote,
                xPct: 92,
                yPct: yPct !== undefined ? Math.min(98, Math.max(1, yPct)) : undefined,
              });
              setSelectionBtn(null);
              window.getSelection()?.removeAllRanges();
            }}
            style={{ top: selectionBtn.top, left: selectionBtn.left }}
            className="absolute z-20 sp-btn sp-btn-solid shadow-sm"
          >
            Comment on selection
          </button>
        )}

        {wide && headings.length >= 3 && (
          <nav className="md-outline" aria-label="Outline">
            <div className="md-outline-inner">
              <div className="md-outline-ticks" tabIndex={0} role="button" aria-label="Show outline">
                {headings.slice(0, 32).map((h, i) => (
                  <span key={i} data-current={i === currentHeading} style={{ width: 20 - h.level * 4 }} />
                ))}
              </div>
              <div className="md-outline-list">
                {headings.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    data-current={i === currentHeading}
                    onClick={(e) => {
                      e.stopPropagation();
                      scrollToTarget(h.slug);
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

        <Article html={html} floating={floatingHeader} />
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
