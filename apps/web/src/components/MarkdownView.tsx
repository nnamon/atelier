import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AnnotationAnchor, AnnotationThread, PresenceActor } from "@atelier/shared";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";
import { renderSafeMarkdown } from "../lib/markdown.js";

interface MarkdownViewProps {
  content: string;
  theme: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  presence?: PresenceActor[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  focusNonce?: number;
  floatingHeader?: boolean;
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number) => void;
  onLocationChange?: (loc: { section?: string }) => void;
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  theme,
  annotateMode,
  annotations,
  presence,
  pinNumbers,
  activeAnnotationId,
  focusNonce = 0,
  floatingHeader = false,
  onPickAnchor,
  onSelectAnnotation,
  onScrollTop,
  onLocationChange,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleWrapRef = useRef<HTMLDivElement>(null);
  const lastFocusNonceRef = useRef<number>(0);
  const lastSectionRef = useRef<string>("");
  const locTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const annotationsRef = useRef<AnnotationThread[]>(annotations);
  annotationsRef.current = annotations;
  const selectAnnRef = useRef(onSelectAnnotation);
  selectAnnRef.current = onSelectAnnotation;
  const locCbRef = useRef(onLocationChange);
  locCbRef.current = onLocationChange;
  const [selectionBtn, setSelectionBtn] = useState<{
    top: number;
    left: number;
    quote: string;
  } | null>(null);

  const html = useMemo(() => renderSafeMarkdown(content), [content]);

  // Lazy-load Mermaid only when ```mermaid blocks are present
  useEffect(() => {
    const root = articleWrapRef.current;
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
          const { svg } = await mermaid.render(`md-mmd-${Date.now()}-${idx}`, code);
          if (!cancelled) el.innerHTML = svg;
        } catch {
          if (!cancelled) {
            const pre = document.createElement("pre");
            const codeEl = document.createElement("code");
            codeEl.textContent = code;
            pre.appendChild(codeEl);
            el.replaceChildren(pre);
          }
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [html, theme]);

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

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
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

  const openPins = annotations.filter((a) => a.status === "open");

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        onScrollTop?.(el.scrollTop, Math.max(0, el.scrollHeight - el.clientHeight));
        if (locCbRef.current) {
          if (locTimerRef.current) clearTimeout(locTimerRef.current);
          locTimerRef.current = setTimeout(() => {
            const root = articleWrapRef.current;
            const scroller = scrollRef.current;
            if (!root || !scroller) return;
            const topEdge = scroller.getBoundingClientRect().top + 90;
            const headings = root.querySelectorAll<HTMLElement>("article h1, article h2, article h3");
            let current = "";
            for (const h of headings) {
              if (h.getBoundingClientRect().top <= topEdge) {
                current = (h.textContent ?? "").trim().slice(0, 80);
              } else {
                break;
              }
            }
            if (current && current !== lastSectionRef.current) {
              lastSectionRef.current = current;
              locCbRef.current?.({ section: current });
            }
          }, 350);
        }
      }}
      className={`relative w-full h-full overflow-y-auto overflow-x-hidden bg-[var(--bg)] ${
        annotateMode ? "cursor-crosshair select-text" : ""
      }`}
    >
      {annotateMode && (
        <div className="sticky top-0 z-20 flex items-center justify-between px-4 py-1.5 text-[11px] mono border-b border-[var(--border)] bg-[var(--bg-subtle)]">
          <span>ANNOTATE MODE — Click a block or highlight text to pin · Esc to cancel</span>
          <span className="text-[var(--live)]">● Active</span>
        </div>
      )}

      {/* Non-blocking author-attributed comment pill strip (never overlaps words!) */}
      {openPins.length > 0 && onSelectAnnotation && (
        <div
          className={`max-w-[820px] mx-auto px-4 sm:px-7 ${
            floatingHeader ? "pt-14" : "pt-3"
          } flex flex-wrap items-center gap-1.5`}
        >
          {openPins.map((pin, idx) => {
            const color = colorForAuthor(pin.authorLabel, pin.authorType, presence);
            const active = pin.id === activeAnnotationId;
            return (
              <button
                key={pin.id}
                type="button"
                data-atelier-pin="1"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectAnnotation(pin.id);
                }}
                style={{ ["--pin-color" as string]: color }}
                title={`${pin.authorLabel}: ${pin.body}`}
                className={`obs-ann-pill ${active ? "is-active" : ""}`}
              >
                <span className="obs-ann-pill-dot">{pinNumbers?.get(pin.id) ?? idx + 1}</span>
                <span className="obs-ann-pill-who">
                  {shortActorLabel(pin.authorLabel)}
                  {pin.replies.length > 0 ? ` +${pin.replies.length}` : ""}
                </span>
              </button>
            );
          })}
        </div>
      )}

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
            + Comment selection
          </button>
        )}

        <article
          className={`swiss-prose ${floatingHeader && openPins.length === 0 ? "swiss-prose-floating" : ""}`}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
};
