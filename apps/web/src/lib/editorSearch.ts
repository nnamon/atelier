import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  searchKeymap,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers, type Command, type Panel } from "@codemirror/view";
import { isDialogOpen } from "../components/ui.js";
import { keepKeyboard, keyName } from "./keyboard.js";

/** Counting more would hold up typing in a long text. */
const MAX_COUNT = 1000;
const COUNT_AGAIN_MS = 200;
/** Shows some of the text around what was found. */
const MARGIN = 80;

const OPTIONS = [
  { name: "caseSensitive", text: "Aa", title: "Match case" },
  { name: "wholeWord", text: "Word", title: "Whole words" },
  { name: "regexp", text: ".*", title: "Regular expression" },
] as const;

type Tags = Pick<HTMLElementTagNameMap, "div" | "span" | "button" | "input">;

function el<K extends keyof Tags>(tag: K, props: Partial<Tags[K]>, ...children: Node[]): Tags[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function matchesOf(state: EditorState, query: SearchQuery): number[] {
  const starts: number[] = [];
  if (!query.valid) return starts;
  const cursor = query.getCursor(state);
  for (let next = cursor.next(); !next.done && starts.length <= MAX_COUNT; next = cursor.next()) starts.push(next.value.from);
  return starts;
}

function createPanel(view: EditorView): Panel {
  const button = (textContent: string, title: string, onclick: () => void, className = "sp-btn sp-btn-ghost") =>
    el("button", { type: "button", textContent, title, ariaLabel: title, className, onclick });
  const field = (placeholder: string) => {
    const input = el("input", { type: "text", placeholder, ariaLabel: placeholder, className: "sp-input", spellcheck: false });
    input.oninput = () => {
      didReplace = false;
      commit();
    };
    return input;
  };

  /** The last thing done here, so undoing is about the text and not about a field. */
  let didReplace = false;
  const replace = (run: Command) => (didReplace = run(view));

  const find = field("Find");
  // Where CodeMirror puts the cursor when the search is opened again.
  find.setAttribute("main-field", "true");
  const replacement = field("Replace with");
  const status = el("span", { className: "sp-search-count", role: "status" });
  const options = OPTIONS.map(({ name, text, title }) => {
    const toggle = button(text, title, () => {
      toggle.ariaPressed = String(toggle.ariaPressed !== "true");
      commit();
      find.focus();
    });
    return { name, toggle };
  });

  let query = getSearchQuery(view.state);
  let matches: number[] = [];
  let timer = 0;

  const show = () => {
    const at = matches.indexOf(view.state.selection.main.from) + 1;
    const total = matches.length > MAX_COUNT ? `${MAX_COUNT}+` : String(matches.length);
    status.textContent = !query.search ? "" : !query.valid ? "Not valid" : !matches.length ? "Nothing found" : at ? `${at} of ${total}` : total;
  };
  const count = () => {
    matches = matchesOf(view.state, query);
    show();
  };
  const fill = () => {
    if (find.value !== query.search) find.value = query.search;
    if (replacement.value !== query.replace) replacement.value = query.replace;
    for (const { name, toggle } of options) toggle.ariaPressed = String(query[name]);
    count();
  };

  /** Like a browser, it goes to what was found while somebody still types. */
  function commit(): void {
    const isOn = Object.fromEntries(options.map(({ name, toggle }) => [name, toggle.ariaPressed === "true"]));
    // Line ends and tabs are written as such in a regular expression only.
    query = new SearchQuery({ search: find.value, replace: replacement.value, literal: !isOn.regexp, ...isOn });
    view.dispatch({ effects: setSearchQuery.of(query) });
    count();
    const next = matches.find((from) => from >= view.state.selection.main.from) ?? matches[0];
    if (next === undefined || document.activeElement === replacement) return;
    const { from, to } = query.getCursor(view.state, next).next().value;
    view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { yMargin: MARGIN }) });
  }

  const dom = el(
    "div",
    { className: "sp-search", role: "search" },
    find,
    status,
    button("↑", "Previous (Shift Enter)", () => void findPrevious(view)),
    button("↓", "Next (Enter)", () => void findNext(view)),
    ...options.map(({ toggle }) => toggle),
    el(
      "span",
      { className: "sp-search-replace" },
      replacement,
      button("Replace", "Replace this one (Enter)", () => void replace(replaceNext)),
      button("All", "Replace all", () => void replace(replaceAll))
    ),
    button("×", "Close (Escape)", () => void closeSearchPanel(view), "sp-icon-btn")
  );
  dom.onmousedown = keepKeyboard;
  dom.onkeydown = (e) => {
    if (e.isComposing) return;
    const isUndo = didReplace && (e.metaKey || e.ctrlKey) && keyName(e) === "z";
    if (runScopeHandlers(view, e, isUndo ? "editor" : "search-panel")) return e.preventDefault();
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    if (e.target === replacement) replace(replaceNext);
    else (e.shiftKey ? findPrevious : findNext)(view);
  };
  fill();

  return {
    dom,
    mount: () => find.select(),
    update(update) {
      dom.toggleAttribute("data-readonly", update.state.readOnly);
      const changed = getSearchQuery(update.state);
      if (!changed.eq(query)) {
        query = changed;
        fill();
      } else if (update.docChanged) {
        clearTimeout(timer);
        timer = window.setTimeout(count, COUNT_AGAIN_MS);
      } else if (update.selectionSet) show();
    },
    destroy: () => clearTimeout(timer),
  };
}

/** Searching in an editor. The browser can't do it, because only the lines on screen are in the page. */
export const editorSearch: Extension = [
  search({ createPanel, literal: true, scrollToMatch: (range) => EditorView.scrollIntoView(range, { yMargin: MARGIN }) }),
  keymap.of(searchKeymap),
];

/** Leads the key for searching to an editor that does not have the keyboard. Returns a function that stops it. */
export function catchSearchKey(editor: () => EditorView | null): () => void {
  const onKey = (e: KeyboardEvent) => {
    const view = editor();
    const isSearch = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && keyName(e) === "f";
    if (!view || !isSearch || e.defaultPrevented || isDialogOpen()) return;
    e.preventDefault();
    openSearchPanel(view);
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
