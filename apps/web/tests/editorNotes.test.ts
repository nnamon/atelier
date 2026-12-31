import { describe, expect, test } from "bun:test";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { quoteAt, type AnnotationAnchor, type AnnotationThread } from "@atelier/shared";
import { actorInitials, colorForAuthor, shortActorLabel } from "../src/lib/actor.js";
import { editorNotes, placeOfComment, setNotes } from "../src/lib/editorNotes.js";

const DOC = "# Limits\n\nThe first timeout is short.\n\n- The second timeout is long.\n- And there is a third.\n";

const comment = (id: string, anchor: Partial<AnnotationAnchor>, status: "open" | "resolved" = "open") =>
  ({ id, status, anchor: { type: "text", ...anchor }, replies: [] }) as unknown as AnnotationThread;

/** A comment on the words that stand at a place of the document. */
function commentAt(id: string, at: number, words: string) {
  expect(DOC.slice(at, at + words.length)).toBe(words);
  return comment(id, quoteAt(DOC, at, at + words.length));
}

function editor(annotations: AnnotationThread[]) {
  let state = EditorState.create({ doc: DOC, extensions: editorNotes(() => {}) });
  const change = (spec: TransactionSpec) => void (state = state.update(spec).state);
  const show = (all: AnnotationThread[]) =>
    change({ effects: setNotes.of({ annotations: all, activeIds: [], presence: [], others: [] }) });
  show(annotations);
  return {
    change,
    show,
    wordsOf(id: string) {
      const place = placeOfComment(state, id);
      return place && state.sliceDoc(place.from, place.to);
    },
    placeOf: (id: string) => placeOfComment(state, id),
  };
}

describe("editorNotes", () => {
  const second = DOC.lastIndexOf("timeout");

  test("marks the words that were meant, and only those of open comments", () => {
    const { placeOf, wordsOf } = editor([
      commentAt("a", second, "timeout"),
      comment("b", { quote: "short", line: 3 }, "resolved"),
      comment("c", { line: 5 }),
      comment("d", { quote: "Nothing like that is here" }),
      comment("e", { line: 500 }),
    ]);
    expect(placeOf("a")).toEqual({ from: second, to: second + 7 });
    expect(placeOf("c")).toEqual({ from: DOC.indexOf("- The"), to: DOC.indexOf("- The") });
    expect(["b", "d", "e"].map(wordsOf)).toEqual([undefined, undefined, undefined]);
  });

  test("goes along with what somebody types", () => {
    const { change, wordsOf } = editor([commentAt("a", second, "timeout")]);
    change({ changes: { from: 0, insert: "A timeout, another timeout and one more timeout.\n\n" } });
    expect(wordsOf("a")).toBe("timeout");
    const at = DOC.lastIndexOf("timeout") + 50;
    change({ changes: { from: at + 4, insert: "-" } });
    expect(wordsOf("a")).toBe("time-out");
    // What is typed right before or after the words isn't a part of them.
    change({ changes: [{ from: at, insert: "long " }, { from: at + 8, insert: "s" }] });
    expect(wordsOf("a")).toBe("time-out");
  });

  test("finds words again that were cut out and put in elsewhere", () => {
    const line = "- The second timeout is long.\n";
    const { change, show, wordsOf, placeOf } = editor([commentAt("a", second, "timeout")]);
    change({ changes: { from: DOC.indexOf(line), to: DOC.indexOf(line) + line.length } });
    expect(wordsOf("a")).toBe("");
    change({ changes: { from: 0, insert: line } });
    show([commentAt("a", second, "timeout")]);
    expect(placeOf("a")).toEqual({ from: 13, to: 20 });
  });
});

test("people have short names, initials and colours", () => {
  expect(shortActorLabel("Anonymous Narwhal")).toBe("Narwhal");
  expect(actorInitials("Anonymous Narwhal")).toBe("NA");
  expect(actorInitials("T3 Agent", "agent")).toBe("AI");
  expect(colorForAuthor("T3 Agent", "agent")).toBe("#16A34A");
});
