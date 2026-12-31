import { useCallback, useReducer } from "react";
import { entryKey } from "./nav.js";
import { recall, remember } from "./storage.js";

/**
 * Where somebody was, in everything this tab has shown. Each place is kept twice: for the step in the tab's history, so
 * that Back and a reload return to exactly there, and for the thing itself, so that opening it again goes on from there.
 */
const KEY = "atelier_places";
const MAX_PLACES = 300;

let places: Map<string, unknown>;
try {
  places = new Map(JSON.parse(recall("sessionStorage", KEY) ?? "[]"));
} catch {
  places = new Map();
}

let timer: ReturnType<typeof setTimeout> | null = null;
function store(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  remember("sessionStorage", KEY, JSON.stringify([...places]));
}
window.addEventListener("pagehide", store);

const here = (subject: string) => `${entryKey()} ${subject}`;

export function savePlace(subject: string, place: unknown): void {
  for (const key of [here(subject), subject]) {
    // Last in the map is the most recently used.
    places.delete(key);
    places.set(key, place);
  }
  while (places.size > MAX_PLACES) places.delete(places.keys().next().value!);
  timer ??= setTimeout(store, 300);
}

/** The place for this step in the history. Undefined when nobody has been anywhere yet. */
export const placeOfStep = <T>(subject: string) => places.get(here(subject)) as T | undefined;

export const lastPlace = <T>(subject: string) => places.get(subject) as T | undefined;

/** Where to open something: where it was in this step, or else where somebody last left it, unless a `#part` is asked for. */
export const openingPlace = <T>(subject: string) =>
  placeOfStep<T>(subject) ?? (window.location.hash ? undefined : lastPlace<T>(subject));

function useSavePlace<T>(subject: string): (place: T) => void {
  const [, render] = useReducer((n: number) => n + 1, 0);
  return useCallback(
    (place: T) => {
      savePlace(subject, place);
      render();
    },
    [subject]
  );
}

const slideSubject = (deck: string) => `slide:${deck}`;

/** The slide somebody is on in a deck, or undefined if nobody has been to one yet. */
export const useSlide = (deck: string): [index: number | undefined, setIndex: (index: number) => void] => [
  openingPlace<number>(slideSubject(deck)),
  useSavePlace(slideSubject(deck)),
];

/** Whether somebody has moved on to another slide in this step already. */
export const hasSlide = (deck: string) => placeOfStep(slideSubject(deck)) !== undefined;

/** `useState` for something like a search, which Back and a reload return to. */
export function useStepState<T>(subject: string, initial: T): [T, (next: T) => void] {
  return [placeOfStep<T>(subject) ?? initial, useSavePlace(subject)];
}

/**
 * Puts a scroller in its place, and again whenever something in it changes size: images, diagrams and math arrive late.
 * Ends after a moment, or as soon as somebody moves. Returns a way to end it earlier.
 */
export function holdPlace(scroller: HTMLElement, content: Element, put: () => void): () => void {
  const observer = new ResizeObserver(put);
  const inputs = ["wheel", "touchstart", "pointerdown"];
  const release = () => {
    observer.disconnect();
    clearTimeout(timeout);
    for (const type of inputs) scroller.removeEventListener(type, release);
    window.removeEventListener("keydown", release);
  };
  const timeout = setTimeout(release, 1500);
  put();
  observer.observe(content);
  for (const type of inputs) scroller.addEventListener(type, release, { passive: true });
  window.addEventListener("keydown", release);
  return release;
}
