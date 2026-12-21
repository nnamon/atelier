import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AnnotationAnchor, AnnotationThread, PresenceActor } from "@atelier/shared";
import { colorForAuthor, shortActorLabel } from "../lib/actor.js";
import { renderSafeMarkdown } from "../lib/markdown.js";
import {
  findBestDomBlock,
  findBestSourceLine,
  snippetFromSourceLine,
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
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleWrapRef = useRef<HTMLDivElement>(null);
  const lastFocusNonceRef = useRef<number>(0);
  const lastJumpNonceRef = useRef<number>(0);
  const restoredAnchorNonceRef = useRef<number>(0);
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

  // Restore exact reading position BEFORE first paint (0 flash of top of page!) when switching from Edit/Raw -> Reading
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const root = articleWrapRef.current;
    if (!scroller || !root || !initialAnchor) return;
    if (initialAnchor.nonce <= 0 || initialAnchor.nonce === restoredAnchorNonceRef.current) return;
    restoredAnchorNonceRef.current = initialAnchor.nonce;
    suppressChromeUntilRef.current = Date.now() + 450;

    const blocks = Array.from(
      root.querySelectorAll<HTMLElement>(
        "article h1, article h2, article h3, article h4, article p, article li, article blockquote, article pre, article tr"
      )
    );
    const matched = findBestDomBlock(blocks, contentRef.current, initialAnchor, scroller);
    const topMargin = floatingHeader ? 56 : 16;
    if (matched) {
      const scrollerRect = scroller.getBoundingClientRect();
      const targetTop =
        matched.getBoundingClientRect().top - scrollerRect.top + scroller.scrollTop - topMargin;
      scroller.scrollTop = Math.max(0, Math.round(targetTop));
    } else {
      const maxSt = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = Math.round(
        Math.min(1, Math.max(0, initialAnchor.ratio)) * maxSt
      );
    }
    const maxSt = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    onScrollTop?.(scroller.scrollTop, maxSt, true);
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
      const scrollerRect = scroller.getBoundingClientRect();
      const probeTop = scrollerRect.top + (floatingHeader ? 56 : 16);

      const blocks = Array.from(
        root.querySelectorAll<HTMLElement>(
          "article h1, article h2, article h3, article h4, article p, article li, article blockquote, article pre, article tr"
        )
      );
      let topBlock: HTMLElement | null = null;
      for (const b of blocks) {
        const r = b.getBoundingClientRect();
        if (r.height > 0 && r.bottom > probeTop + 8) {
          topBlock = b;
          break;
        }
      }
      const snippet = (topBlock?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
      const line = findBestSourceLine(contentRef.current, snippet, ratio);
      return { line, snippet, ratio };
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
    const blocks = Array.from(
      root.querySelectorAll<HTMLElement>(
        "article h1, article h2, article h3, article h4, article p, article li, article blockquote, article pre, article tr"
      )
    );
    const matched = findBestDomBlock(
      blocks,
      contentRef.current,
      { line: jumpToLine.line, snippet: "", ratio },
      scroller
    );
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

    const blocks = Array.from(
      root.querySelectorAll<HTMLElement>(
        "article h1, article h2, article h3, article h4, article p, article li, article blockquote, article pre, article tr"
      )
    );
    const headings = Array.from(
      root.querySelectorAll<HTMLElement>("article h1, article h2, article h3, article h4")
    );
    const totalLines = Math.max(1, contentRef.current.split("\n").length);

    for (const actor of remotePresence) {
      if (actor.activeFile && activeFile && actor.activeFile !== activeFile) continue;

      let matched: HTMLElement | null = null;
      if (actor.activeLine && actor.activeLine >= 1) {
        const ratio = Math.min(1, Math.max(0, (actor.activeLine - 1) / Math.max(1, totalLines - 1)));
        const lineSnippet = snippetFromSourceLine(contentRef.current, actor.activeLine);
        matched = findBestDomBlock(
          blocks,
          contentRef.current,
          { line: actor.activeLine, snippet: lineSnippet, ratio },
          scroller
        );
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
        const isSilent = Date.now() < suppressChromeUntilRef.current;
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
            for (const h of headings) {
              if (h.getBoundingClientRect().top <= topEdge) {
                current = (h.textContent ?? "").trim().slice(0, 80);
              } else {
                break;
              }
            }
            if (current && current !== lastSectionRef.current) {
              lastSectionRef.current = current;
              const maxSt = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
              const ratio = Math.min(1, Math.max(0, scroller.scrollTop / maxSt));
              const line = findBestSourceLine(contentRef.current, current, ratio);
              locCbRef.current?.({ line, section: current });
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
