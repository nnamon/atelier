import { isDialogOpen } from "../components/ui.js";

/** Marks the part of a page that scrolls. The page itself never does, so keys have to be led to that part. */
export const stage = { "data-stage": true } as const;
const STAGE = "[data-stage], .cm-scroller";

/** Gives the keyboard to `el`, unless something here has it already, or the page that this one is embedded in. */
export function takeKeyboard(el: HTMLElement | null): void {
  // Safari can take a moment to see that a page it has just opened is in use.
  const isInUse = document.hasFocus() || window.parent === window;
  if (isInUse && document.activeElement === document.body) el?.focus({ preventScroll: true });
}

function isInScroller(el: Element | null): boolean {
  for (; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

const SCROLL_KEYS = [" ", "PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp"];
const HAS_OWN_KEYS = "input, textarea, select, iframe, [contenteditable='true'], [role='menu'] *";

// The browser scrolls whatever has the keyboard once this is done.
window.addEventListener(
  "keydown",
  (e) => {
    if (!SCROLL_KEYS.includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || isDialogOpen()) return;
    const el = document.activeElement;
    if (el?.matches(HAS_OWN_KEYS) || (e.key === " " && el?.matches("a, button, summary, [role='button']"))) return;
    if (isInScroller(el)) return;
    for (const part of document.querySelectorAll<HTMLElement>(STAGE)) {
      // Hidden ones don't take it.
      part.focus({ preventScroll: true });
      if (document.activeElement === part) return;
    }
  },
  true
);

/** What a key is called in shortcuts. On a Greek or Cyrillic keyboard, `key` is a letter of that alphabet. */
export function keyName(e: KeyboardEvent): string {
  const isOtherLetter = e.key > "\x7f" && e.keyCode >= 65 && e.keyCode <= 90 && !e.altKey;
  return (isOtherLetter ? String.fromCharCode(e.keyCode) : e.key).toLowerCase();
}

/** For a toolbar: its buttons work without taking the keyboard from what somebody reads or writes. */
export function keepKeyboard(e: React.MouseEvent | MouseEvent): void {
  if (!(e.target as Element).closest("input, textarea")) e.preventDefault();
}
