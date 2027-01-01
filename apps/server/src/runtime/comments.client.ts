/**
 * Comments on a page: what somebody points at, and where that is now. `sandbox.ts` bundles this into the pages of the studio.
 */
import type { AnnotationAnchor, HostToSandboxPayload, SandboxPinItem, SandboxToHostPayload } from "@atelier/shared";
import { MAX_SELECTOR, MAX_TAG_NAME, quoteAt, quoteOf, type Passage } from "@atelier/shared/quotes";
import { TextOnPage } from "@atelier/shared/textOnPage";

interface Page {
  post(message: SandboxToHostPayload): void;
  selectorOf(el: Element): string;
  /** For taking somebody to another place on the page. */
  scroll(go: () => void): void;
}

/** What a comment is about, as it is on the page now. */
interface Subject {
  el: Element;
  /** The words, if it is about some. */
  range: Range | null;
  /** Whether nothing is left of them. */
  isEmpty: boolean;
  /** The boxes around it that only show a part of what is in them. */
  boxes: Element[];
  /** Whether it stays on screen when the page scrolls. */
  isStuck: boolean;
}

interface Point {
  x: number;
  y: number;
}

/** Where a pin goes, and how far to the right what it is about reaches. */
interface Spot extends Point {
  right: number;
}

interface Pin {
  item: SandboxPinItem;
  button: HTMLButtonElement;
  subject: Subject | null;
}

/** On everything that isn't a part of the page. */
const OWN = "data-atelier-ui";
const NO_WORDS = `script, style, noscript, template, title, [${OWN}]`;
const CONTROLS =
  "a, button, input, select, textarea, label, summary, video, audio, [draggable='true'], [contenteditable]:not([contenteditable='false'])";
/** What a press, a tap or a click are made of. The page doesn't get to hear of them while somebody points at a part of it. */
const PRESSES = "pointerdown pointerup mousedown mouseup click dblclick touchstart touchend dragstart".split(" ");
/** A pointer that moves by less didn't mean to. */
const STILL_PX = 6;
/** How close to the edge of the window something is easy to read, below the bar that may be there. */
const EDGE_PX = 64;
const PIN_PX = 20;
/** How long a page may take to show what it has. */
const OPENING_MS = 4_000;

const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
const wordsOf = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a picture, a field or a button without words is called. */
function nameOf(el: Element): string {
  if (!el.matches("img, input, textarea, select, button, a, canvas, video, audio, iframe")) return "";
  if (el instanceof HTMLInputElement && /^(?:button|submit|reset)$/.test(el.type)) return el.value;
  const names = ["alt", "aria-label", "placeholder", "title"].map((name) => el.getAttribute(name)?.trim());
  return names.find(Boolean) ?? "";
}

class PageText extends TextOnPage {
  constructor(page: Element) {
    super();
    this.read(page);
  }

  private read(parent: Element): void {
    for (const node of parent.childNodes) {
      if (node instanceof Text) {
        if (node.data.trim()) this.add(node, node.data);
        else this.separate(" ");
      }
      if (!(node instanceof Element) || node.matches(NO_WORDS)) continue;
      const isInline = getComputedStyle(node).display === "inline" && !/^(?:br|text)$/.test(node.localName);
      if (!isInline) this.separate("\n");
      const before = this.end;
      if (!node.matches("textarea, select")) this.read(node);
      if (this.end === before) this.add(node, nameOf(node));
      if (!isInline) this.separate("\n");
    }
  }

  /** The element that begins with a passage, has this name and ends about there, or else the smallest one that the passage is in. */
  elementAt(passage: Passage, tagName?: string): Element {
    const first = this.pieceAt(passage.from);
    if (!first) return document.body;
    const { node, to } = first;
    let found: Element | undefined;
    let shortest = Infinity;
    for (let el = node instanceof Element ? node : node.parentElement; tagName && el && el !== document.body; el = el.parentElement) {
      const at = this.passageIn(el) ?? passage;
      if (lettersOf(this.text.slice(at.from, passage.from))) break;
      const distance = Math.abs(at.to - passage.to);
      if (el.localName === tagName && distance < shortest) [found, shortest] = [el, distance];
    }
    if (found) return found;
    const shared = passage.to <= to ? node : this.rangeOf(passage).commonAncestorContainer;
    return shared instanceof Element ? shared : shared.parentElement!;
  }
}

const isOwn = (target: EventTarget | null) => target instanceof Element && target.closest(`[${OWN}]`) !== null;

function find(selector: string | undefined): Element | null {
  try {
    return selector ? document.querySelector(selector) : null;
  } catch {
    return null;
  }
}

function subjectOf(el: Element, range: Range | null = null): Subject {
  const boxes: Element[] = [];
  let isStuck = false;
  for (let it: Element | null = el; it && it !== document.documentElement; it = it.parentElement) {
    const { overflowX, overflowY, position } = getComputedStyle(it);
    if (/fixed|sticky/.test(position)) isStuck = true;
    if (it !== el && it !== document.body && (overflowX !== "visible" || overflowY !== "visible")) boxes.push(it);
  }
  return { el, range, isEmpty: range?.collapsed ?? false, boxes, isStuck };
}

/** Whether the page has put something else in its place since. */
const isStale = ({ el, range, isEmpty }: Subject) => !el.isConnected || (range?.collapsed ?? false) !== isEmpty;

const hasOwnWords = (el: Element) => [...el.childNodes].some((node) => node instanceof Text && node.data.trim());

/** The first line of some words. */
function firstLineOf(range: Range): { left: number; right: number; top: number; bottom: number } | null {
  let line: { left: number; right: number; top: number; bottom: number } | null = null;
  for (const { left, right, top, bottom, width } of range.getClientRects()) {
    if (width === 0) continue;
    if (!line) line = { left, right, top, bottom };
    else if (top < line.bottom - 2 && bottom > line.top + 2 && bottom - top < 2 * (line.bottom - line.top)) line.right = Math.max(line.right, right);
    else break;
  }
  return line;
}

function isShown(el: Element): boolean {
  if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const { width, height } = el.getBoundingClientRect();
  return width > 0 || height > 0;
}

/** How much of what is under it a colour hides, from 0 to 1. */
function alphaOf(color: string): number {
  const [, alpha = "1"] = /^(?:rgba\(.*,|.*\/) *([\d.]+)\)$/.exec(color) ?? [];
  return Number(alpha);
}

/** Whether something else is on top of it there, such as a dialog or a bar that stays in place. */
function isCovered(el: Element, { x, y }: Point): boolean {
  const top = document.elementsFromPoint(x, y).find((it) => !isOwn(it));
  if (!top || el.contains(top) || getComputedStyle(el).pointerEvents === "none") return false;
  for (let it: Element | null = top; it && !it.contains(el); it = it.parentElement) {
    if (alphaOf(getComputedStyle(it).backgroundColor) > 0.3) return true;
  }
  return false;
}

const isWithin = ({ x, y }: Point, el: Element) => {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  return x >= left - 1 && x <= right + 1 && y >= top - 1 && y <= bottom + 1;
};

export function startComments({ post, selectorOf, scroll }: Page) {
  // ---------- What is on the page ----------

  let text: PageText | null = null;
  const readText = () => {
    watch();
    return (text ??= new PageText(document.body));
  };

  /** Finds what a comment is about by its words, or by its place in the page if it has none. */
  const locate = (anchor: AnnotationAnchor): Subject | null => {
    const there = find(anchor.selector);
    if (!anchor.quote) return there && subjectOf(there);
    const page = readText();
    const quote = quoteOf(anchor);
    if (anchor.before === undefined && page.text) {
      // Before 0.9, comments didn't say what stood around their words.
      const at = there && page.passageIn(there);
      quote.near = at ? at.from / page.text.length : (anchor.docY ?? 0) / (anchor.docHeight ?? 1);
    }
    const found = page.find(quote);
    if (found) {
      const tagName = anchor.type === "text" ? undefined : anchor.tagName;
      const el = page.elementAt(found, tagName);
      // The words may have been changed together with some next to them, but it's still about one element.
      const words = el.localName === tagName && page.passageIn(el);
      return subjectOf(el, page.rangeOf(words || found));
    }
    // A clock or a counter shows other numbers by now.
    const constant = (it: string) => lettersOf(it).replace(/\p{N}/gu, "");
    const now = there?.textContent!.slice(0, 4 * anchor.quote.length) ?? "";
    return there && constant(now).startsWith(constant(anchor.quote)) ? subjectOf(there) : null;
  };

  const isAboutWords = ({ el, range }: Subject, { type, elXPct }: AnnotationAnchor) =>
    range !== null && (type === "text" || elXPct === undefined || hasOwnWords(el));

  /** Where on the screen its pin goes: after the first line of its words, or next to where somebody clicked. */
  const spotOf = (anchor: AnnotationAnchor, subject: Subject | null): Spot | null => {
    const { innerWidth, innerHeight } = window;
    if (!subject) {
      const { quote, selector, xPct, yPct, docX, docY, docWidth } = anchor;
      if (quote || selector) return null;
      if (docX !== undefined && docY !== undefined) {
        const x = (docWidth ? (docX / docWidth) * document.documentElement.scrollWidth : docX) - scrollX;
        return { x, y: docY - scrollY, right: x };
      }
      if (xPct === undefined || yPct === undefined) return null;
      return { x: (xPct * innerWidth) / 100, y: (yPct * innerHeight) / 100, right: 0 };
    }
    if (!isShown(subject.el)) return null;
    const line = isAboutWords(subject, anchor) ? firstLineOf(subject.range!) : null;
    const box = subject.el.getBoundingClientRect();
    const { elXPct = 50, elYPct = 50 } = anchor;
    const at = line
      ? { x: line.right, y: line.top + 2 }
      : { x: box.left + (box.width * elXPct) / 100, y: box.top + (box.height * elYPct) / 100 };
    if (subject.boxes.some((it) => !isWithin(at, it))) return null;
    if (isCovered(subject.el, line ? { x: at.x - 2, y: (line.top + line.bottom) / 2 } : at)) return null;
    return line ? { x: at.x + 8, y: at.y, right: line.right } : { x: at.x + 9, y: at.y - 9, right: box.right };
  };

  // ---------- Drawing ----------

  const draw = (parent: Element, style: string): HTMLElement => {
    const el = document.createElement("div");
    el.setAttribute(OWN, "1");
    el.style.cssText = `${style};pointer-events:none;z-index:2147483644`;
    parent.append(el);
    return el;
  };
  const addStyles = (css: string): HTMLStyleElement => {
    const el = document.createElement("style");
    el.setAttribute(OWN, "1");
    el.textContent = css;
    (document.head ?? document.documentElement).append(el);
    return el;
  };

  let layers: { page: HTMLElement; window: HTMLElement } | null = null;
  const layersOnPage = () => {
    if (layers) return layers;
    addStyles(`
.atelier-pin{all:initial;position:absolute;display:flex;align-items:center;height:${PIN_PX}px;border-radius:999px;background:var(--pin-color);color:#fff;font:700 9.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;cursor:pointer;pointer-events:auto;opacity:.88;translate:-${PIN_PX / 2}px -50%;box-shadow:0 0 0 1.5px var(--pin-ring,#fff)}
html[data-theme="dark"] .atelier-pin{--pin-ring:#000}
.atelier-pin:hover,.atelier-pin.is-active{opacity:1;z-index:1}
.atelier-pin.is-active{box-shadow:0 0 0 1.5px var(--pin-ring,#fff),0 0 0 3.5px var(--pin-color)}
.atelier-pin.is-at-edge{flex-direction:row-reverse;translate:calc(${PIN_PX / 2}px - 100%) -50%}
.atelier-pin b,.atelier-pin i{all:unset;white-space:nowrap}
.atelier-pin b{min-width:${PIN_PX}px;text-align:center}
.atelier-pin i{display:none;padding:0 8px 0 2px}
.atelier-pin.is-at-edge i{padding:0 2px 0 8px}
.atelier-pin:hover i{display:block}
@media print{[${OWN}]{display:none!important}}`);
    const page = draw(document.documentElement, "position:absolute;top:0;left:0;width:0;height:0");
    return (layers = { page, window: draw(document.documentElement, "position:fixed;top:0;left:0;width:0;height:0") });
  };

  const makeBox = (style: string) => {
    let el: HTMLElement | undefined;
    return {
      show({ left, top, width, height }: DOMRect) {
        el ??= draw(document.documentElement, `position:fixed;box-sizing:border-box;${style}`);
        Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, display: "block" });
      },
      hide: () => el && (el.style.display = "none"),
    };
  };
  const hoverBox = makeBox("border:1.5px solid #16A34A;background:rgba(22,163,74,.08)");
  const subjectBox = makeBox("border:2px solid #16A34A;background:rgba(22,163,74,.12);border-radius:2px");

  let highlighting = 0;
  /** Draws a box around what a comment is about, for some time or until the next call. */
  const highlight = (anchor?: AnnotationAnchor, subject?: Subject | null, ms = Infinity) => {
    cancelAnimationFrame(highlighting);
    const until = performance.now() + ms;
    const step = () => {
      if (!anchor || !subject?.el.isConnected || performance.now() > until) return subjectBox.hide();
      subjectBox.show((isAboutWords(subject, anchor) ? subject.range! : subject.el).getBoundingClientRect());
      highlighting = requestAnimationFrame(step);
    };
    step();
  };

  // ---------- Pins ----------

  let pins: Pin[] = [];

  const placePins = () => {
    const { page, window: screen } = layersOnPage();
    const origin = page.getBoundingClientRect();
    const taken: Point[] = [];
    // One that the page is just drawing again stays where it was, until what it is about is found again.
    const placed = pins.filter(({ subject }) => !subject || !isStale(subject));
    const spots = placed.map((pin) => ({ ...pin, spot: spotOf(pin.item.anchor, pin.subject) }));
    for (const { item, button, subject, spot } of spots) {
      button.style.display = spot ? "" : "none";
      if (!spot) continue;
      // No pin may make the page wider.
      const reach = Math.max(document.documentElement.clientWidth, spot.right) - PIN_PX / 2 - 2;
      spot.x = Math.max(PIN_PX / 2 + 2, Math.min(spot.x, reach));
      const isTaken = (it: Point) => Math.abs(it.x - spot.x) < PIN_PX - 2 && Math.abs(it.y - spot.y) < PIN_PX - 2;
      while (taken.some(isTaken)) {
        if (spot.x + PIN_PX <= reach) spot.x += PIN_PX;
        else spot.y += PIN_PX;
      }
      taken.push(spot);
      const isStuck = subject ? subject.isStuck : item.anchor.docX === undefined;
      const layer = isStuck ? screen : page;
      if (button.parentElement !== layer) layer.append(button);
      // A page that starts with a heading right at its top has no room above it.
      const y = Math.max(PIN_PX / 2 + 2, spot.y - (isStuck ? 0 : origin.top));
      button.style.left = `${Math.round(spot.x - (isStuck ? 0 : origin.left))}px`;
      button.style.top = `${Math.round(y)}px`;
      button.classList.toggle("is-at-edge", spot.x > innerWidth - 140);
    }
  };

  let frame = 0;
  const reposition = () => {
    if (pins.length > 0) frame ||= requestAnimationFrame(() => ((frame = 0), placePins()));
  };

  let searching: ReturnType<typeof setTimeout> | undefined;
  let searchTook = 0;
  /** Looks for what the comments are about in what the page shows now. */
  const search = () => {
    searching = undefined;
    const started = performance.now();
    for (const pin of pins) pin.subject = locate(pin.item.anchor);
    placePins();
    searchTook = performance.now() - started;
  };

  const onChange = (changes: MutationRecord[]) => {
    if (changes.every(({ target }) => isOwn(target))) return;
    text = null;
    if (pins.length === 0) return;
    reposition();
    // This must not take much of the time of a large page that never rests.
    searching ??= setTimeout(search, Math.max(150, 20 * searchTook));
  };

  let isWatching = false;
  const watch = () => {
    if (isWatching) return;
    isWatching = true;
    // Some pages put another body in place of theirs.
    new MutationObserver(onChange).observe(document.documentElement, { childList: true, characterData: true, subtree: true });
    new ResizeObserver(reposition).observe(document.body, { box: "border-box" });
    for (const type of ["resize", "load"]) window.addEventListener(type, reposition, { passive: true });
    document.addEventListener("scroll", reposition, { capture: true, passive: true });
    // Nothing tells of a class that hides something, or of an animation that moves it.
    setInterval(() => document.hidden || reposition(), 500);
  };

  const buttonFor = (item: SandboxPinItem): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "atelier-pin";
    button.setAttribute(OWN, "1");
    button.dataset.atelierPinId = item.id;
    button.append(document.createElement("b"), document.createElement("i"));
    const pinOf = () => pins.find(({ item: { id } }) => id === item.id);
    button.addEventListener("pointerenter", () => highlight(pinOf()?.item.anchor, pinOf()?.subject));
    button.addEventListener("pointerleave", () => highlight());
    return button;
  };

  const setPins = (items: SandboxPinItem[]) => {
    const former = new Map(pins.map((pin) => [pin.item.id, pin]));
    pins = items.map((item) => {
      const pin = former.get(item.id);
      former.delete(item.id);
      const button = pin?.button ?? buttonFor(item);
      button.classList.toggle("is-active", item.active);
      button.title = `${item.authorLabel}: ${item.body}`;
      button.style.setProperty("--pin-color", item.color);
      button.firstChild!.textContent = String(item.number);
      button.lastChild!.textContent = item.shortLabel;
      const isSameAnchor = pin && JSON.stringify(pin.item.anchor) === JSON.stringify(item.anchor);
      return { item, button, subject: isSameAnchor ? pin.subject : locate(item.anchor) };
    });
    for (const { button } of former.values()) button.remove();
    // Nothing tells that the pointer has left one of those.
    if (former.size > 0) highlight();
    if (pins.length === 0) return;
    watch();
    placePins();
  };

  // ---------- Showing a comment ----------

  let looking: ReturnType<typeof setTimeout> | undefined;
  /** Goes to what a comment is about, which a page that was just opened may not have built yet. */
  const show = (anchor: AnnotationAnchor) => {
    clearTimeout(looking);
    const isOpening = performance.now() < OPENING_MS;
    const behavior = isOpening ? "instant" : "smooth";
    const deadline = Math.max(performance.now() + 200, OPENING_MS);
    const look = () => {
      const subject = locate(anchor);
      for (let el = subject?.el.closest("details"); el; el = el.parentElement?.closest("details")) el.open = true;
      if (subject && isShown(subject.el)) {
        const part = isAboutWords(subject, anchor) ? subject.range! : subject.el;
        const { top, bottom, left, right, width, height } = part.getBoundingClientRect();
        const middle = { x: (left + right) / 2, y: (top + Math.min(bottom, innerHeight)) / 2 };
        const isInView =
          top >= EDGE_PX && Math.min(bottom, top + innerHeight / 2) <= innerHeight - EDGE_PX && left >= 0 && right <= innerWidth &&
          subject.boxes.every((box) => isWithin(middle, box));
        scroll(() => {
          if (isInView) return;
          const el = part instanceof Range && part.startContainer instanceof Text ? part.startContainer.parentElement! : subject.el;
          el.scrollIntoView({ behavior, block: height > innerHeight * 0.7 ? "start" : "center", inline: "nearest" });
        });
        // Around everything, it would tell nothing.
        if (width * height < 0.6 * innerWidth * innerHeight) highlight(anchor, subject, 2_400);
        return post({ type: "anchor_shown", isThere: true });
      }
      const spot = subject ? null : spotOf(anchor, null);
      // The page may still get long enough for that.
      const isReachable = spot && spot.y + scrollY < document.documentElement.scrollHeight;
      if (!isReachable && performance.now() < deadline) return void (looking = setTimeout(look, 100));
      const isInView = spot && spot.y > EDGE_PX && spot.y < innerHeight - EDGE_PX;
      if (spot && !isInView) scroll(() => window.scrollBy({ top: spot.y - innerHeight / 2, behavior }));
      post({ type: "anchor_shown", isThere: spot !== null });
    };
    look();
  };

  // ---------- Pointing at something ----------

  let isAnnotating = false;
  let press: Point | null = null;
  /** Whether that is on words that are selected already. */
  let isOnSelection = false;
  /** The clicks that a tap makes arrive after what it picked. */
  let quietUntil = 0;
  let crosshair: HTMLStyleElement | undefined;

  const selectedRange = (): Range | null => {
    const selection = getSelection();
    return selection?.rangeCount && selection.toString().trim() ? selection.getRangeAt(0) : null;
  };
  const pick = (el: Element, passage: Passage | null, { x, y }: Point, isSelection: boolean) => {
    const page = readText();
    const box = el.getBoundingClientRect();
    const { scrollWidth, scrollHeight } = document.documentElement;
    const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 1000) / 10)) : 50);
    // The words of nearly the whole page don't tell which part of it is meant.
    const isTelling = passage && (isSelection || passage.to - passage.from < 0.8 * page.text.length || hasOwnWords(el));
    const { quote, ...around } = isTelling ? quoteAt(page.text, passage.from, passage.to) : { quote: "" };
    const selector = selectorOf(el);
    quietUntil = performance.now() + 600;
    getSelection()?.removeAllRanges();
    hoverBox.hide();
    post({
      type: "annotate_pick",
      anchor: {
        type: isSelection ? "text" : el instanceof HTMLCanvasElement ? "point" : "element",
        // The server would reject the whole comment if one of these were longer.
        selector: selector.length <= MAX_SELECTOR ? selector : undefined,
        tagName: el.localName.length <= MAX_TAG_NAME ? el.localName : undefined,
        ...(quote ? { quote: wordsOf(quote), ...around } : {}),
        xPct: percent(x, innerWidth),
        yPct: percent(y, innerHeight),
        elXPct: percent(x - box.left, box.width),
        elYPct: percent(y - box.top, box.height),
        docX: Math.max(0, Math.round(x + scrollX)),
        docY: Math.max(0, Math.round(y + scrollY)),
        docWidth: scrollWidth,
        docHeight: scrollHeight,
      },
    });
  };

  const pickWords = (range: Range) => {
    const { commonAncestorContainer: shared } = range;
    const el = shared instanceof Element ? shared : shared.parentElement!;
    const { left, top } = range.getBoundingClientRect();
    pick(el, readText().passageOf(range), { x: left, y: top }, true);
  };

  const pickAt = (point: Point) => {
    const el = document.elementFromPoint(point.x, point.y);
    if (el && !isOwn(el)) pick(el, readText().passageIn(el), point, false);
  };

  const onPress = (e: Event) => {
    // Some pages press their own buttons.
    if (!e.isTrusted) return;
    if (isOwn(e.target)) {
      // The page has no part in what somebody does with a pin.
      e.stopImmediatePropagation();
      if (!e.type.startsWith("touch")) e.preventDefault();
      const pin = (e.target as Element).closest<HTMLElement>("[data-atelier-pin-id]");
      if (pin && e.type === "click") post({ type: "select_annotation", annotationId: pin.dataset.atelierPinId! });
      return;
    }
    if (e.type === "pointerdown") quietUntil = 0;
    if (!isAnnotating && performance.now() > quietUntil) return;
    e.stopImmediatePropagation();
    if (e.type === "click" || e.type === "dblclick" || e.type === "dragstart") e.preventDefault();
    // Other things are left to the browser, which selects words when somebody drags over them.
    if (e.type === "mousedown" && (isOnSelection || (e.target instanceof Element && e.target.closest(CONTROLS)))) e.preventDefault();
    if (!isAnnotating) return;
    if (e.type === "pointerdown") {
      const { clientX, clientY, button, isPrimary, shiftKey } = e as PointerEvent;
      press = isPrimary && button === 0 ? { x: clientX, y: clientY } : null;
      const isHere = ({ left, right, top, bottom }: DOMRect) => clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
      isOnSelection = [...(selectedRange()?.getClientRects() ?? [])].some(isHere);
      if (!shiftKey && !isOnSelection) getSelection()?.removeAllRanges();
    } else if (e.type === "pointerup") {
      const { clientX, clientY } = e as PointerEvent;
      const start = press;
      press = null;
      const range = selectedRange();
      if (!start) return;
      if (range) pickWords(range);
      else if (Math.hypot(clientX - start.x, clientY - start.y) < STILL_PX) pickAt({ x: clientX, y: clientY });
    }
  };
  for (const type of PRESSES) window.addEventListener(type, onPress, { capture: true, passive: type.startsWith("touch") });
  // A finger that scrolls the page.
  window.addEventListener("pointercancel", () => (press = null), true);

  let lastSent = 0;
  window.addEventListener(
    "pointermove",
    ({ clientX: x, clientY: y, pointerType }) => {
      const now = Date.now();
      if (now - lastSent > 90 && innerWidth > 0 && innerHeight > 0) {
        lastSent = now;
        const percent = (part: number, whole: number) => Math.round((part / whole) * 1000) / 10;
        post({ type: "pointer_move", xPct: percent(x, innerWidth), yPct: percent(y, innerHeight) });
      }
      if (!isAnnotating) return;
      const el = pointerType !== "touch" && !press ? document.elementFromPoint(x, y) : null;
      if (el && !isOwn(el)) hoverBox.show(el.getBoundingClientRect());
      else hoverBox.hide();
    },
    { capture: true, passive: true }
  );
  window.addEventListener("scroll", hoverBox.hide, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", hoverBox.hide);

  const setAnnotating = (isOn: boolean) => {
    isAnnotating = isOn;
    isOnSelection = false;
    press = null;
    crosshair ??= addStyles("*{cursor:crosshair!important}");
    crosshair.media = isOn ? "all" : "not all";
    hoverBox.hide();
    // Somebody selected something first.
    const range = isOn && selectedRange();
    const box = range && range.getBoundingClientRect();
    if (box && box.bottom > 0 && box.top < innerHeight) pickWords(range);
  };

  return {
    isAnnotating: () => isAnnotating,
    /** Takes a message of the studio. Returns whether it was about comments. */
    receive(message: HostToSandboxPayload): boolean {
      if (message.type === "set_annotate_mode") setAnnotating(message.enabled);
      else if (message.type === "sync_pins") setPins(message.pins);
      else if (message.type === "show_anchor") show(message.anchor);
      else return false;
      return true;
    },
  };
}
