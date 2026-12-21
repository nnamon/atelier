import React, { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, drawSelection, dropCursor, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { yCollab } from "y-codemirror.next";
import type { AnnotationAnchor, AnnotationThread, PresenceActor } from "@atelier/shared";
import { obsidianLivePreviewExtension } from "../lib/obsidianMarkdown.js";
import {
  obsidianCollabOverlayExtension,
  setCollabOverlayEffect,
} from "../lib/obsidianCollabOverlay.js";

interface ObsidianMarkdownEditorProps {
  ytext: Y.Text | null;
  readOnlyContent?: string;
  activeFile: string;
  synced: boolean;
  awareness: Awareness | null;
  theme: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  focusNonce?: number;
  remotePresence?: PresenceActor[];
  jumpToLine?: { line: number; nonce: number } | null;
  onLocationChange?: (loc: { line: number; section?: string }) => void;
  onSaveCheckpoint: () => void;
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number) => void;
  floatingHeader?: boolean;
}

function nearestHeadingForLine(view: EditorView, lineNum: number): string | undefined {
  for (let ln = Math.min(lineNum, view.state.doc.lines); ln >= 1; ln--) {
    const text = view.state.doc.line(ln).text;
    const m = text.match(/^#{1,4}\s+(.+)$/);
    if (m) return m[1]!.trim().slice(0, 80);
  }
  return undefined;
}

export const ObsidianMarkdownEditor: React.FC<ObsidianMarkdownEditorProps> = ({
  ytext,
  readOnlyContent,
  activeFile,
  synced,
  awareness,
  theme,
  annotateMode,
  annotations,
  pinNumbers,
  activeAnnotationId,
  focusNonce = 0,
  remotePresence = [],
  jumpToLine = null,
  onLocationChange,
  onSaveCheckpoint,
  onPickAnchor,
  onSelectAnnotation,
  onScrollTop,
  floatingHeader = true,
}) => {
  const outerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editableComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const saveRef = useRef(onSaveCheckpoint);
  saveRef.current = onSaveCheckpoint;
  const scrollCbRef = useRef(onScrollTop);
  scrollCbRef.current = onScrollTop;
  const locCbRef = useRef(onLocationChange);
  locCbRef.current = onLocationChange;
  const selectAnnRef = useRef(onSelectAnnotation);
  selectAnnRef.current = onSelectAnnotation;
  const lastReportedLineRef = useRef<number>(0);
  const lastFocusNonceRef = useRef<number>(0);
  const lastOverlayKeyRef = useRef<string>("");
  const annotationsRef = useRef<AnnotationThread[]>(annotations);
  annotationsRef.current = annotations;

  const [selectionBtn, setSelectionBtn] = useState<{
    top: number;
    left: number;
    quote: string;
  } | null>(null);

  const isHistorical = readOnlyContent !== undefined;
  const isReadOnly = isHistorical || annotateMode;

  const editorTheme = useMemo(
    () =>
      EditorView.theme(
        {
          "&": {
            height: "100%",
            backgroundColor: "var(--bg)",
            color: "var(--fg)",
            fontFamily: "var(--font-sans)",
            fontSize: "16px",
          },
          ".cm-scroller": {
            overflowY: "auto",
            overflowX: "hidden",
            overflowAnchor: "none",
            fontFamily: "var(--font-sans)",
            lineHeight: "1.75",
            WebkitOverflowScrolling: "touch",
          },
          ".cm-content": {
            width: "100%",
            maxWidth: "min(820px, 100%)",
            minWidth: "0",
            boxSizing: "border-box",
            margin: "0 auto",
            caretColor: "var(--fg)",
            minHeight: "100%",
          },
          ".cm-line": {
            padding: "1px 0",
          },
          ".cm-selectionBackground, ::selection": {
            backgroundColor:
              theme === "dark" ? "rgba(255,255,255,0.2)" : "rgba(0,0,0,0.12)",
          },
          ".cm-cursor": {
            borderLeftColor: "var(--fg)",
            borderLeftWidth: "1.5px",
          },
          ".cm-ySelectionInfo": {
            fontFamily: "var(--font-mono)",
            fontSize: "10px",
            padding: "1px 4px",
            borderRadius: "2px",
            opacity: "1",
          },
        },
        { dark: theme === "dark" }
      ),
    [theme]
  );

  // Mount CodeMirror Live Preview bound directly to Y.Text (or read-only historical content)
  useEffect(() => {
    if (!hostRef.current) return;
    if (!isHistorical && (!synced || !ytext)) return;

    let undoManager: Y.UndoManager | null = null;
    const collabExtensions = [];
    if (!isHistorical && ytext) {
      undoManager = new Y.UndoManager(ytext);
      collabExtensions.push(yCollab(ytext, awareness, { undoManager }));
    } else {
      collabExtensions.push(history(), keymap.of(historyKeymap));
    }

    const reportCursorLocation = (view: EditorView) => {
      const head = view.state.selection.main.head;
      const lineNum = view.state.doc.lineAt(head).number;
      if (lineNum !== lastReportedLineRef.current) {
        lastReportedLineRef.current = lineNum;
        locCbRef.current?.({
          line: lineNum,
          section: nearestHeadingForLine(view, lineNum),
        });
      }
    };

    const state = EditorState.create({
      doc: isHistorical ? readOnlyContent : ytext!.toString(),
      extensions: [
        EditorView.lineWrapping,
        drawSelection(),
        dropCursor(),
        markdown(),
        obsidianCollabOverlayExtension(),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            reportCursorLocation(update.view);
          }
        }),
        keymap.of([
          ...defaultKeymap,
          {
            key: "Mod-s",
            run: () => {
              saveRef.current();
              return true;
            },
          },
        ]),
        editableComp.current.of([
          EditorState.readOnly.of(isReadOnly),
          EditorView.editable.of(!isReadOnly),
        ]),
        themeComp.current.of([editorTheme, obsidianLivePreviewExtension(theme)]),
        ...collabExtensions,
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    lastOverlayKeyRef.current = "";

    const scroller = view.scrollDOM;
    let scrollLocTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scrollCbRef.current?.(scroller.scrollTop, maxScrollTop);
      if (scrollLocTimer) clearTimeout(scrollLocTimer);
      scrollLocTimer = setTimeout(() => {
        if (!viewRef.current) return;
        const rect = scroller.getBoundingClientRect();
        const pos = view.posAtCoords({ x: rect.left + 40, y: rect.top + 80 });
        if (pos !== null) {
          const ln = view.state.doc.lineAt(pos).number;
          if (ln !== lastReportedLineRef.current) {
            lastReportedLineRef.current = ln;
            locCbRef.current?.({
              line: ln,
              section: nearestHeadingForLine(view, ln),
            });
          }
        }
      }, 280);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      if (scrollLocTimer) clearTimeout(scrollLocTimer);
      scroller.removeEventListener("scroll", onScroll);
      view.destroy();
      viewRef.current = null;
      undoManager?.destroy();
    };
  }, [ytext, synced, awareness, isHistorical, readOnlyContent]);

  // Push non-blocking comment highlights, author pills, and live remote presence into CodeMirror
  // Deduplicated by structural key so own-presence echoes after stopping scroll never trigger no-op CM6 transactions!
  const overlayKey = useMemo(() => {
    const annSig = annotations
      .filter((a) => a.status === "open")
      .map((a) => `${a.id}:${a.replies.length}:${a.anchor.line ?? ""}:${a.anchor.quote ?? ""}`)
      .join("|");
    const presSig = remotePresence
      .map((p) => `${p.actorId}:${p.activeLine ?? ""}:${p.activeFile ?? ""}:${p.color}:${p.label}`)
      .join("|");
    return `${activeFile}::${activeAnnotationId ?? ""}::${annSig}::${presSig}`;
  }, [annotations, activeAnnotationId, remotePresence, activeFile]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (lastOverlayKeyRef.current === overlayKey) return;
    lastOverlayKeyRef.current = overlayKey;
    view.dispatch({
      effects: setCollabOverlayEffect.of({
        annotations,
        pinNumbers: pinNumbers ?? new Map(),
        activeAnnotationId: activeAnnotationId ?? null,
        remotePresence,
        activeFile,
      }),
    });
  }, [overlayKey, annotations, pinNumbers, activeAnnotationId, remotePresence, activeFile, synced, isHistorical]);

  // Jump straight to a collaborator's line when tapping their avatar in the header
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpToLine) return;
    const targetLn = Math.min(Math.max(1, jumpToLine.line), view.state.doc.lines);
    const lineObj = view.state.doc.line(targetLn);
    view.dispatch({
      effects: EditorView.scrollIntoView(lineObj.from, { y: "center" }),
    });
  }, [jumpToLine]);

  // Reconfigure editable & theme compartments cleanly without losing scroll/cursor/undo!
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editableComp.current.reconfigure([
        EditorState.readOnly.of(isReadOnly),
        EditorView.editable.of(!isReadOnly),
      ]),
    });
  }, [isReadOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure([editorTheme, obsidianLivePreviewExtension(theme)]),
    });
  }, [editorTheme, theme]);

  // Scroll & highlight anchored quote ONLY when the user explicitly clicks a thread (focusNonce increments),
  // NEVER when annotations refetch in the background while reading!
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeAnnotationId || focusNonce <= 0 || focusNonce === lastFocusNonceRef.current) {
      return;
    }
    lastFocusNonceRef.current = focusNonce;
    const ann = annotationsRef.current.find((a) => a.id === activeAnnotationId);
    if (!ann?.anchor.quote) return;
    const needle = ann.anchor.quote.trim().slice(0, 60).toLowerCase();
    const docLower = view.state.doc.toString().toLowerCase();
    const idx = docLower.indexOf(needle);
    if (idx !== -1) {
      view.dispatch({
        effects: EditorView.scrollIntoView(idx, { y: "center" }),
      });
    }
  }, [activeAnnotationId, focusNonce]);

  // Selection-based "+ Comment selection" button (works in both reading & editing!)
  useEffect(() => {
    if (!onPickAnchor) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const checkSelection = () => {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : "";
      const outer = outerRef.current;
      if (!text || text.length < 3 || !outer || !sel || sel.rangeCount === 0) {
        setSelectionBtn(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!outer.contains(range.commonAncestorContainer)) {
        setSelectionBtn(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const outerRect = outer.getBoundingClientRect();
      setSelectionBtn({
        top: Math.max(52, rect.top - outerRect.top - 36),
        left: Math.min(Math.max(12, outerRect.width - 160), Math.max(12, rect.left - outerRect.left)),
        quote: text.slice(0, 220),
      });
    };
    const onSelChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(checkSelection, 140);
    };
    document.addEventListener("selectionchange", onSelChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelChange);
    };
  }, [onPickAnchor]);

  // Clicking an explicit end-of-line comment pill (or highlighted text when read-only) opens that thread,
  // while tapping highlighted text in edit mode places the cursor cleanly so you can edit without drawer interruption!
  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const annEl = target.closest<HTMLElement>(
      isReadOnly ? "[data-ann-id]" : "[data-atelier-pin][data-ann-id]"
    );
    if (annEl && !annotateMode && selectAnnRef.current) {
      const annId = annEl.dataset.annId;
      if (annId && !window.getSelection()?.toString().trim()) {
        e.stopPropagation();
        selectAnnRef.current(annId);
        return;
      }
    }

    if (!annotateMode || !onPickAnchor || !viewRef.current) return;
    if (window.getSelection()?.toString().trim()) return;
    if (target.closest("[data-atelier-pin]")) return;

    const view = viewRef.current;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    const lineObj = pos !== null ? view.state.doc.lineAt(pos) : null;
    const quote = (lineObj?.text || target.textContent || "")
      .replace(/^#+\s*/, "")
      .trim()
      .slice(0, 180);

    const contentRect = view.contentDOM.getBoundingClientRect();
    const xPct = Math.round(((e.clientX - contentRect.left) / Math.max(1, contentRect.width)) * 1000) / 10;
    const yPct = Math.round(((e.clientY - contentRect.top) / Math.max(1, contentRect.height)) * 1000) / 10;

    onPickAnchor({
      type: "element",
      line: lineObj?.number,
      quote: quote || undefined,
      xPct: Math.min(98, Math.max(2, xPct)),
      yPct: Math.min(98, Math.max(1, yPct)),
    });
  };

  return (
    <div
      ref={outerRef}
      onClick={handleContainerClick}
      className={`relative w-full h-full flex flex-col bg-[var(--bg)] overflow-hidden ${
        annotateMode ? "cursor-crosshair" : ""
      }`}
    >
      {annotateMode && (
        <div className="shrink-0 z-20 flex items-center justify-between px-4 py-1.5 text-[11px] mono border-b border-[var(--border)] bg-[var(--bg-subtle)]">
          <span>ANNOTATE MODE — Click any line or select text to pin · Esc to cancel</span>
          <span className="text-[var(--live)]">● Active</span>
        </div>
      )}

      {selectionBtn && onPickAnchor && (
        <button
          type="button"
          data-atelier-pin="1"
          onMouseDown={(e) => {
            e.preventDefault();
            onPickAnchor({ type: "text", quote: selectionBtn.quote });
            setSelectionBtn(null);
            window.getSelection()?.removeAllRanges();
          }}
          style={{ top: selectionBtn.top, left: selectionBtn.left }}
          className="absolute z-30 sp-btn sp-btn-solid shadow-sm"
        >
          + Comment selection
        </button>
      )}

      {!isHistorical && !synced ? (
        <div className="flex-1 min-h-0 w-full flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
          Syncing live Markdown…
        </div>
      ) : (
        <div
          ref={hostRef}
          className={`obsidian-editor ${floatingHeader ? "obsidian-floating" : ""} flex-1 min-h-0 w-full overflow-hidden`}
        />
      )}
    </div>
  );
};
