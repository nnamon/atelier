import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** Uploads files and resolves to the text that should reference them. */
export type FileInserter = (files: File[]) => Promise<string>;

/** Paste or drop files into an editor: they upload, and a reference lands at the cursor. */
export function fileDropExtension(getInserter: () => FileInserter | undefined): Extension {
  const insert = (view: EditorView, files: File[]) => {
    void getInserter()!(files).then((text) => {
      // The cursor may have moved during the upload; insert wherever it is now.
      if (text && view.dom.isConnected) view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
    });
  };
  const usable = (view: EditorView, list: FileList | undefined) =>
    list && list.length > 0 && getInserter() && !view.state.readOnly ? [...list] : null;

  return EditorView.domEventHandlers({
    paste(e, view) {
      const files = usable(view, e.clipboardData?.files);
      // Copying from Word or Sheets puts both text and a picture of it on the clipboard: prefer the text.
      if (!files || e.clipboardData?.getData("text/plain")) return false;
      e.preventDefault();
      insert(view, files);
      return true;
    },
    drop(e, view) {
      const files = usable(view, e.dataTransfer?.files);
      if (!files) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos !== null) view.dispatch({ selection: { anchor: pos } });
      insert(view, files);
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
