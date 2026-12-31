import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, drawSelection, dropCursor, keymap } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { quoteAt, quoteFinder, quoteOf, type AnnotationAnchor, type AnnotationThread, type PresenceActor } from "@atelier/shared";
import type { Passage } from "../lib/articleText.js";
import { editorNotes, passageAt, placeOfComment, setNotes } from "../lib/editorNotes.js";
import { catchSearchKey, editorSearch } from "../lib/editorSearch.js";
import { fileDropExtension, type FileInserter } from "../lib/fileDrop.js";
import { openEditorAt, type EditorPlace } from "../lib/editorAnchor.js";
import { livePreview } from "../lib/livePreview.js";
import { liveText } from "../lib/liveText.js";
import { markdownKeys } from "../lib/markdownKeys.js";
import type { NotesLayout } from "../lib/notes.js";
import type { ReadingAnchor, ReadingPlace } from "../lib/readingAnchor.js";
import { NotesLayer } from "./MarginNotes.js";
import { toast } from "./ui.js";

interface ObsidianMarkdownEditorProps {
  ytext: Y.Text | null;
  activeFile: string;
  awareness: Awareness | null;
  theme: "light" | "dark";
  annotateMode: boolean;
  annotations: AnnotationThread[];
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  focusNonce?: number;
  presence: PresenceActor[];
  remotePresence?: PresenceActor[];
  jumpToLine?: { line: number; nonce: number } | null;
  initialAnchor?: ReadingAnchor | null;
  onRegisterAnchorCapture?: (fn: (() => ReadingPlace | null) | null) => void;
  onLocationChange?: (loc: { line: number; section?: string }) => void;
  onSaveCheckpoint: () => void;
  /** Finds the files that pictures and links name. */
  resolveUrl?: (href: string) => string | null;
  /** Uploads pasted or dropped files; resolves to the text to insert. */
  onInsertFiles?: FileInserter;
  onPickAnchor?: (anchor: AnnotationAnchor) => void;
  onSelectAnnotation?: (id: string) => void;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number, silent?: boolean) => void;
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
  activeFile,
  awareness,
  theme,
  resolveUrl,
  annotateMode,
  annotations,
  pinNumbers,
  activeAnnotationId,
  focusNonce = 0,
  presence,
  remotePresence,
  jumpToLine = null,
  initialAnchor = null,
  onRegisterAnchorCapture,
  onLocationChange,
  onSaveCheckpoint,
  onInsertFiles,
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
  const insertFilesRef = useRef(onInsertFiles);
  insertFilesRef.current = onInsertFiles;
  const scrollCbRef = useRef(onScrollTop);
  scrollCbRef.current = onScrollTop;
  const locCbRef = useRef(onLocationChange);
  locCbRef.current = onLocationChange;
  const lastReportedLineRef = useRef<number>(0);
  const lastFocusNonceRef = useRef<number>(0);
  const initialAnchorRef = useRef<ReadingAnchor | null>(initialAnchor);
  initialAnchorRef.current = initialAnchor;
  const usedAnchorRef = useRef(0);
  const placeRef = useRef<EditorPlace | null>(null);
  const lastPlaceRef = useRef<ReadingPlace | undefined>(undefined);

  /** The part that scrolls. What belongs to a line of the text is put in there, so that it goes along. */
  const [scrollerEl, setScrollerEl] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<NotesLayout | null>(null);
  const [pointedId, setPointedId] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ top: number; left: number; passage: Passage } | null>(null);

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

  // Mount CodeMirror Live Preview bound directly to Y.Text
  useEffect(() => {
    if (!hostRef.current || !ytext) return;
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
      doc: ytext.toString(),
      extensions: [
        EditorView.lineWrapping,
        // The bars that float over the text cover this much of it, so the cursor has to stay in between.
        EditorView.scrollMargins.of(({ documentPadding }) => ({ top: documentPadding.top, bottom: 80 })),
        fileDropExtension(() => insertFilesRef.current),
        drawSelection(),
        dropCursor(),
        editorNotes(setLayout),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            reportCursorLocation(update.view);
          }
        }),
        keymap.of([
          ...markdownKeys,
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
          EditorState.readOnly.of(annotateMode),
          EditorView.editable.of(!annotateMode),
        ]),
        themeComp.current.of([editorTheme, livePreview(theme, resolveUrl)]),
        editorSearch,
        liveText(ytext, awareness),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setScrollerEl(view.scrollDOM);

    const scroller = view.scrollDOM;
    let scrollLocTimer: ReturnType<typeof setTimeout> | null = null;
    let suppressChromeUntil = 0;

    // An editor that is made anew, after a sync for example, goes on where the one before it was.
    const anchor = initialAnchorRef.current;
    const place = openEditorAt(
      view,
      (anchor?.nonce !== usedAnchorRef.current && anchor) || lastPlaceRef.current,
      60,
      () => (suppressChromeUntil = Date.now() + 450)
    );
    if (anchor) usedAnchorRef.current = anchor.nonce;
    placeRef.current = place;

    const onScroll = () => {
      const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const isSilent = Date.now() < suppressChromeUntil;
      scrollCbRef.current?.(scroller.scrollTop, maxScrollTop, isSilent);
      if (scrollLocTimer) clearTimeout(scrollLocTimer);
      scrollLocTimer = setTimeout(() => {
        if (!viewRef.current) return;
        lastPlaceRef.current = place.capture();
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
      place.release();
      placeRef.current = null;
      scroller.removeEventListener("scroll", onScroll);
      view.destroy();
      viewRef.current = null;
      setScrollerEl(null);
    };
  }, [ytext, awareness]);

  useEffect(() => catchSearchKey(() => viewRef.current), []);

  // Register synchronous reading-place capture so toggling back to Reading / Raw keeps exact line!
  useEffect(() => {
    if (!onRegisterAnchorCapture) return;
    onRegisterAnchorCapture(() => placeRef.current?.capture() ?? null);
    return () => onRegisterAnchorCapture(null);
  }, [onRegisterAnchorCapture]);

  const others = useMemo(
    () => (remotePresence ?? []).filter((it) => !it.activeFile || it.activeFile === activeFile),
    [remotePresence, activeFile]
  );
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: setNotes.of({ annotations, activeIds: [activeAnnotationId, pointedId], presence, others }),
    });
  }, [scrollerEl, annotations, activeAnnotationId, pointedId, presence, others]);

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
        EditorState.readOnly.of(annotateMode),
        EditorView.editable.of(!annotateMode),
      ]),
    });
  }, [annotateMode]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure([editorTheme, livePreview(theme, resolveUrl)]),
    });
  }, [editorTheme, theme, resolveUrl]);

  // Only when somebody asks for a comment, and never because the comments were loaded again.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeAnnotationId || focusNonce <= 0 || focusNonce === lastFocusNonceRef.current) return;
    lastFocusNonceRef.current = focusNonce;
    const anchor = annotations.find((a) => a.id === activeAnnotationId)?.anchor;
    if (!anchor?.quote && !anchor?.line) return;
    const place = placeOfComment(view.state, activeAnnotationId) ?? quoteFinder(view.state.doc.toString())(quoteOf(anchor));
    if (place) view.dispatch({ effects: EditorView.scrollIntoView(place.from, { y: "center" }) });
    else toast("What this comment is about isn't in the text anymore");
  }, [scrollerEl, activeAnnotationId, focusNonce]);

  // Follows the selection of a mouse, a finger or the keyboard.
  useEffect(() => {
    if (!onPickAnchor) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      const view = viewRef.current;
      const selected = window.getSelection();
      const range = selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0) : null;
      if (!view || !range || !view.contentDOM.contains(range.commonAncestorContainer)) return setSelection(null);
      // The page only has the part that is drawn, but the editor has no selection of its own while nobody can write in it.
      const { empty, from, to } = view.state.selection.main;
      const passage = empty
        ? { from: view.posAtDOM(range.startContainer, range.startOffset), to: view.posAtDOM(range.endContainer, range.endOffset) }
        : { from, to };
      if (view.state.sliceDoc(passage.from, passage.to).trim().length < 2) return setSelection(null);

      const screen = view.scrollDOM.getBoundingClientRect();
      const [top, bottom] = [screen.top + (floatingHeader ? 52 : 8), screen.bottom - 90];
      const [start, end] = [view.coordsAtPos(passage.from, 1), view.coordsAtPos(passage.to, -1)];
      const isStartVisible = start && start.top - 40 >= top;
      const at = isStartVisible ? start.top - 40 : Math.min(bottom, Math.max(top, (end?.bottom ?? bottom) + 8));
      const x = ((isStartVisible ? start : end)?.left ?? screen.left) - screen.left;
      setSelection({
        top: at - screen.top + view.scrollDOM.scrollTop,
        left: Math.min(Math.max(12, screen.width - 190), Math.max(12, x)),
        passage,
      });
    };
    const onChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 140);
    };
    document.addEventListener("selectionchange", onChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
    };
  }, [onPickAnchor, floatingHeader]);

  const pick = (type: "text" | "element", { from, to }: Passage) => {
    const { doc } = viewRef.current!.state;
    onPickAnchor?.({ type, ...quoteAt(doc.toString(), from, to), line: doc.lineAt(from).number, filePath: activeFile });
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    const target = e.target as Element;
    if (!annotateMode || !view?.contentDOM.contains(target) || window.getSelection()?.toString().trim()) return;
    const passage = passageAt(view, target, { x: e.clientX, y: e.clientY });
    if (passage) pick("element", passage);
  };

  return (
    <div
      ref={outerRef}
      onClick={handleClick}
      className={`relative w-full h-full flex flex-col bg-[var(--bg)] overflow-hidden ${
        annotateMode ? "cursor-crosshair" : ""
      }`}
    >
      {scrollerEl &&
        createPortal(
          <>
            {selection && onPickAnchor && (
              <button
                type="button"
                data-atelier-pin="1"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  pick("text", selection.passage);
                  setSelection(null);
                  window.getSelection()?.removeAllRanges();
                }}
                style={{ top: selection.top, left: selection.left }}
                className="absolute z-30 sp-btn sp-btn-solid shadow-sm"
              >
                Comment on selection
              </button>
            )}
            {layout && (
              <NotesLayer
                layout={layout}
                theme={theme}
                pinNumbers={pinNumbers}
                activeAnnotationId={activeAnnotationId}
                onSelectAnnotation={onSelectAnnotation}
                onPoint={setPointedId}
              />
            )}
          </>,
          scrollerEl
        )}

      <div
        ref={hostRef}
        className={`obsidian-editor ${floatingHeader ? "obsidian-floating" : ""} flex-1 min-h-0 w-full overflow-hidden`}
      />
    </div>
  );
};
