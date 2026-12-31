import type { Extension, Transaction } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin } from "@codemirror/view";
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from "y-codemirror.next";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

/** Kept with the text, so that undoing still works after a look at the result or at another file. */
const undoManagers = new WeakMap<Y.Text, Y.UndoManager>();

function undoManagerOf(ytext: Y.Text): Y.UndoManager {
  const manager = undoManagers.get(ytext) ?? new Y.UndoManager(ytext);
  undoManagers.set(ytext, manager);
  return manager;
}

/** Changes of one kind that follow each other quickly are undone together. All others are undone one by one. */
function kindOf(tr: Transaction): "typing" | "deleting" | null {
  if (tr.isUserEvent("input.type")) return "typing";
  return tr.isUserEvent("delete") && !tr.isUserEvent("delete.cut") ? "deleting" : null;
}

/**
 * Ties an editor to a live text. Undoing takes back what was done here and nothing that others did, so the editor must not
 * have CodeMirror's own history, which knows no difference.
 */
export function liveText(ytext: Y.Text, awareness: Awareness | null): Extension {
  const undoManager = undoManagerOf(ytext);
  let last: ReturnType<typeof kindOf> = null;

  return [
    // Before the binding below, which hands every change on to the text.
    ViewPlugin.define(() => ({
      update({ transactions }) {
        for (const tr of transactions) {
          if (tr.annotation(ySyncAnnotation)) continue;
          if (tr.docChanged) {
            const kind = kindOf(tr);
            if (!kind || kind !== last) undoManager.stopCapturing();
            last = kind;
          } else if (tr.selection) last = null;
        }
      },
    })),
    // The binding only knows where the cursor was for changes made in this very editor.
    EditorView.updateListener.of(({ docChanged, changes, view }) => {
      if (!docChanged || !(undoManager.undoing || undoManager.redoing)) return;
      let end = 0;
      changes.iterChangedRanges((_fromA, _toA, _fromB, toB) => (end = toB));
      view.dispatch({ selection: { anchor: end }, scrollIntoView: true });
    }),
    keymap.of(yUndoManagerKeymap),
    yCollab(ytext, awareness, { undoManager }),
  ];
}
