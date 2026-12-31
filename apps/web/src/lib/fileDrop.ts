import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { droppedFiles, localFiles, type LocalFile } from "./uploads.js";

/** Uploads files and resolves to the text that should reference them. */
export type FileInserter = (files: LocalFile[]) => Promise<string>;

/** Paste or drop files into an editor: they upload, and a reference lands at the cursor. */
export function fileDropExtension(getInserter: () => FileInserter | undefined): Extension {
  const insert = async (view: EditorView, files: LocalFile[] | Promise<LocalFile[]>) => {
    const text = await getInserter()!(await files);
    // The cursor may have moved during the upload; insert wherever it is now.
    if (text && view.dom.isConnected) view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
  };
  const canInsert = (view: EditorView, data: DataTransfer | null) =>
    data && data.files.length > 0 && getInserter() && !view.state.readOnly;

  return EditorView.domEventHandlers({
    paste(e, view) {
      // Copying from Word or Sheets puts both text and a picture of it on the clipboard: prefer the text.
      if (!canInsert(view, e.clipboardData) || e.clipboardData!.getData("text/plain")) return false;
      e.preventDefault();
      void insert(view, localFiles(e.clipboardData!.files));
      return true;
    },
    drop(e, view) {
      if (!canInsert(view, e.dataTransfer)) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos !== null) view.dispatch({ selection: { anchor: pos } });
      void insert(view, droppedFiles(e.dataTransfer!));
      return true;
    },
  });
}

/** A filename not already taken; clipboard images all arrive as "image.png". */
export function uniqueFilename(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function markdownReference(filename: string, mimeType: string): string {
  const target = encodeURI(filename).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"));
  const label = filename.replace(/[[\]]/g, "");
  return `${mimeType.startsWith("image/") ? "!" : ""}[${label}](${target})`;
}
