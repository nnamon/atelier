import React, { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yCollab } from "y-codemirror.next";
import { Plus, Save, Trash2 } from "lucide-react";
import { fileDropExtension, type FileInserter } from "../lib/fileDrop.js";
import { openEditorAt, type EditorPlace } from "../lib/editorAnchor.js";
import { MOD } from "../lib/format.js";
import { lastPlace, savePlace } from "../lib/places.js";
import type { ReadingAnchor, ReadingPlace } from "../lib/readingAnchor.js";

interface CollabEditorProps {
  artifactId: string;
  filePaths: string[];
  activeFile: string;
  theme: "light" | "dark";
  readOnlyContent?: string;
  synced: boolean;
  awareness: Awareness | null;
  onSelectFile: (path: string) => void;
  getYText: (path: string) => Y.Text | null;
  onAddFile: (path: string) => void;
  onDeleteFile: (path: string) => void;
  onSaveCheckpoint: () => void;
  /** Uploads pasted or dropped files; resolves to the text to insert. */
  onInsertFiles?: FileInserter;
  onScrollTop?: (scrollTop: number, maxScrollTop?: number, silent?: boolean) => void;
  onLocationChange?: (loc: { line: number }) => void;
  jumpToLine?: { line: number; nonce: number } | null;
  initialAnchor?: ReadingAnchor | null;
  onRegisterAnchorCapture?: (fn: (() => ReadingPlace | null) | null) => void;
  saving?: boolean;
  dirty?: boolean;
}

const swissDarkHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "#E4E4E7", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "#4ADE80" },
  { tag: [tags.number, tags.bool, tags.atom], color: "#38BDF8" },
  { tag: [tags.comment, tags.meta], color: "#71717A", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.propertyName], color: "#FFFFFF" },
  { tag: [tags.typeName, tags.className, tags.tagName], color: "#A1A1AA", fontWeight: "600" },
  { tag: [tags.heading], color: "#FFFFFF", fontWeight: "700" },
  { tag: [tags.link, tags.url], color: "#38BDF8", textDecoration: "underline" },
]);

const swissLightHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "#000000", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "#15803D" },
  { tag: [tags.number, tags.bool, tags.atom], color: "#0369A1" },
  { tag: [tags.comment, tags.meta], color: "#71717A", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.propertyName], color: "#18181B" },
  { tag: [tags.typeName, tags.className, tags.tagName], color: "#3F3F46", fontWeight: "600" },
  { tag: [tags.heading], color: "#000000", fontWeight: "700" },
  { tag: [tags.link, tags.url], color: "#0369A1", textDecoration: "underline" },
]);

function langExtensionFor(filePath: string) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx") || lower.endsWith(".ts")) {
    return javascript({ jsx: true, typescript: true });
  }
  if (lower.endsWith(".jsx") || lower.endsWith(".js")) {
    return javascript({ jsx: true });
  }
  if (lower.endsWith(".html") || lower.endsWith(".svg")) return html();
  if (lower.endsWith(".css")) return css();
  if (lower.endsWith(".json")) return json();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return markdown();
  return [];
}

export const CollabEditor: React.FC<CollabEditorProps> = ({
  artifactId,
  filePaths,
  activeFile,
  theme,
  readOnlyContent,
  synced,
  awareness,
  onSelectFile,
  getYText,
  onAddFile,
  onDeleteFile,
  onSaveCheckpoint,
  onInsertFiles,
  onScrollTop,
  onLocationChange,
  jumpToLine = null,
  initialAnchor = null,
  onRegisterAnchorCapture,
  saving = false,
  dirty = false,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeComp = useRef(new Compartment());
  const saveRef = useRef(onSaveCheckpoint);
  saveRef.current = onSaveCheckpoint;
  const insertFilesRef = useRef(onInsertFiles);
  insertFilesRef.current = onInsertFiles;
  const scrollRef = useRef(onScrollTop);
  scrollRef.current = onScrollTop;
  const locRef = useRef(onLocationChange);
  locRef.current = onLocationChange;
  const lastLineRef = useRef(0);
  const initialAnchorRef = useRef<ReadingAnchor | null>(initialAnchor);
  initialAnchorRef.current = initialAnchor;
  const usedAnchorRef = useRef(0);
  const placeRef = useRef<EditorPlace | null>(null);

  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null);

  const isReadOnly = readOnlyContent !== undefined;
  const ytext = !isReadOnly && synced ? getYText(activeFile) : null;

  const themeExt = useMemo(
    () => [
      EditorView.theme(
        {
          "&": {
            backgroundColor: "var(--bg)",
            color: "var(--fg)",
          },
          ".cm-content": {
            caretColor: "var(--fg)",
            paddingBottom: "52px",
          },
          ".cm-selectionBackground, ::selection": {
            backgroundColor: theme === "dark" ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.12)",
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
      syntaxHighlighting(theme === "dark" ? swissDarkHighlight : swissLightHighlight, {
        fallback: false,
      }),
    ],
    [theme]
  );

  useEffect(() => {
    // The live text is there once the first sync is done.
    if (!hostRef.current || (!isReadOnly && !ytext)) return;

    const undoManager = ytext && new Y.UndoManager(ytext);
    const state = EditorState.create({
      doc: ytext ? ytext.toString() : readOnlyContent,
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        langExtensionFor(activeFile),
        themeComp.current.of(themeExt),
        ytext && undoManager
          ? [
              fileDropExtension(() => insertFilesRef.current),
              yCollab(ytext, awareness, { undoManager }),
              EditorView.updateListener.of((update) => {
                if (update.selectionSet || update.docChanged) {
                  const ln = update.state.doc.lineAt(update.state.selection.main.head).number;
                  if (ln !== lastLineRef.current) {
                    lastLineRef.current = ln;
                    locRef.current?.({ line: ln });
                  }
                }
              }),
              keymap.of([
                {
                  key: "Mod-s",
                  run: () => {
                    saveRef.current();
                    return true;
                  },
                },
              ]),
            ]
          : EditorState.readOnly.of(true),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    const scroller = view.scrollDOM;

    const subject = `source:${artifactId}:${activeFile}`;
    const anchor = initialAnchorRef.current;
    let silentUntil = 0;
    const place = openEditorAt(
      view,
      (anchor?.nonce !== usedAnchorRef.current && anchor) || lastPlace<ReadingPlace>(subject),
      24,
      () => (silentUntil = Date.now() + 350)
    );
    if (anchor) usedAnchorRef.current = anchor.nonce;
    placeRef.current = place;

    let saveTimer = 0;
    const onScroll = () => {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scrollRef.current?.(scroller.scrollTop, max, Date.now() < silentUntil);
      saveTimer ||= window.setTimeout(() => {
        saveTimer = 0;
        savePlace(subject, place.capture());
      }, 200);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      clearTimeout(saveTimer);
      place.release();
      placeRef.current = null;
      scroller.removeEventListener("scroll", onScroll);
      view.destroy();
      viewRef.current = null;
      undoManager?.destroy();
    };
  }, [artifactId, activeFile, ytext, awareness, isReadOnly, readOnlyContent]);

  // A new editor would lose the cursor, the place and the undo history.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: themeComp.current.reconfigure(themeExt) });
  }, [themeExt]);

  useEffect(() => {
    if (!onRegisterAnchorCapture) return;
    onRegisterAnchorCapture(() => placeRef.current?.capture() ?? null);
    return () => onRegisterAnchorCapture(null);
  }, [onRegisterAnchorCapture]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpToLine) return;
    const targetLn = Math.min(Math.max(1, jumpToLine.line), view.state.doc.lines);
    const lineObj = view.state.doc.line(targetLn);
    view.dispatch({
      effects: EditorView.scrollIntoView(lineObj.from, { y: "center" }),
    });
  }, [jumpToLine]);

  const submitNewFile = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFileName.trim().replace(/^\/+/, "");
    if (!clean || filePaths.includes(clean)) return;
    onAddFile(clean);
    onSelectFile(clean);
    setNewFileName("");
    setAddingFile(false);
  };

  return (
    <div className="w-full h-full flex flex-col bg-[var(--bg)] overflow-hidden">
      {/* Hairline file tab bar: scroll isolated to tab strip so Save button stays pinned */}
      <div className="h-9 border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-stretch h-full min-w-0 flex-1 overflow-x-auto">
          {filePaths.map((fp) => {
            const active = fp === activeFile;
            const confirming = confirmDeleteFile === fp;
            return (
              <div
                key={fp}
                className={`flex items-center border-r border-[var(--border)] shrink-0 ${
                  active ? "bg-[var(--bg)] text-[var(--fg)]" : "text-[var(--fg-muted)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteFile(null);
                    onSelectFile(fp);
                  }}
                  className="px-3 h-full mono text-[11px] font-medium cursor-pointer whitespace-nowrap"
                >
                  {fp}
                </button>
                {!isReadOnly && filePaths.length > 1 && active && (
                  confirming ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteFile(null);
                        onDeleteFile(fp);
                      }}
                      className="pr-2 mono text-[11px] text-[var(--danger)] font-semibold cursor-pointer"
                    >
                      Confirm?
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteFile(fp)}
                      title={`Delete ${fp}`}
                      className="pr-2 text-[var(--fg-muted)] hover:text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 size={11} />
                    </button>
                  )
                )}
              </div>
            );
          })}

          {!isReadOnly &&
            (addingFile ? (
              <form onSubmit={submitNewFile} className="flex items-center px-2 gap-1 shrink-0">
                <input
                  autoFocus
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setAddingFile(false);
                      setNewFileName("");
                    }
                  }}
                  onBlur={() => !newFileName.trim() && setAddingFile(false)}
                  placeholder="Component.tsx"
                  className="sp-input !py-0.5 !px-1.5 text-[16px] md:text-[11px] mono !w-32"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setAddingFile(true)}
                className="px-2.5 h-full text-[var(--fg-muted)] hover:text-[var(--fg)] inline-flex items-center cursor-pointer shrink-0"
                title="Add file"
              >
                <Plus size={13} />
              </button>
            ))}
        </div>

        {!isReadOnly && (
          <button
            type="button"
            onClick={onSaveCheckpoint}
            disabled={saving}
            className="mr-2 sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px] shrink-0"
            title={`Save a version (${MOD}S)`}
          >
            {dirty && <span className="w-1.5 h-1.5 rounded-full bg-[var(--warn)]" />}
            <Save size={11} />
            {saving ? "Saving…" : "Save version"}
          </button>
        )}
      </div>

      {!isReadOnly && !synced ? (
        <div className="flex-1 flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
          Syncing live session…
        </div>
      ) : (
        <div ref={hostRef} className="flex-1 overflow-hidden" />
      )}
    </div>
  );
};
