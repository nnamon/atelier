import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { Decoration } from "@codemirror/view";
import { blockPreview } from "../src/lib/blockPreview.js";
import { buildPreview, livePreview } from "../src/lib/livePreview.js";
import { renderUnsanitizedMarkdown } from "../src/lib/markdown.js";

const withoutTags = (html: string) => html.replace(/<[^>]*>/g, " ");

/** What a widget says, without a browser to draw it. */
function textOf(spec: Decoration["spec"]): string {
  const { markdown, html, title, text } = (spec.widget ?? {}) as Record<string, string | undefined>;
  return markdown !== undefined ? withoutTags(renderUnsanitizedMarkdown(markdown)) : withoutTags(html ?? title ?? text ?? "");
}

export function editorState(doc: string, { cursor, isReadOnly = cursor === undefined }: { cursor?: number; isReadOnly?: boolean } = {}): EditorState {
  const state = EditorState.create({
    doc,
    selection: { anchor: cursor ?? 0 },
    extensions: [livePreview("light"), EditorState.readOnly.of(isReadOnly)],
  });
  ensureSyntaxTree(state, doc.length, 20_000);
  return state;
}

/** The text the Edit view shows for a document, with the cursor at a place or nowhere. */
export function shownText(doc: string, cursor?: number): string {
  const state = editorState(doc, { cursor });
  const parts: Array<{ from: number; to: number; text: string }> = [];
  for (const set of [buildPreview(state, [{ from: 0, to: doc.length }]), state.field(blockPreview)]) {
    for (const it = set.iter(); it.value; it.next()) {
      const { spec } = it.value;
      if (it.from < it.to && !spec.class) parts.push({ from: it.from, to: it.to, text: textOf(spec) });
    }
  }
  parts.sort((a, b) => a.from - b.from || b.to - a.to);
  let shown = "";
  let pos = 0;
  for (const { from, to, text } of parts) {
    if (from < pos) continue;
    shown += doc.slice(pos, from) + text;
    pos = to;
  }
  return shown + doc.slice(pos);
}
