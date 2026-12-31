import { useCallback, useEffect, useReducer, useRef } from "react";

/** Work that takes less than this, in ms, can be done with every letter. */
const QUICK = 25;

/** How long to wait for a pause in the typing, and how long at most, if it takes `cost` to show a text. All in ms. */
export function patience(cost: number): { pause: number; most: number } {
  if (cost < QUICK) return { pause: 0, most: 0 };
  return { pause: Math.min(500, Math.max(100, cost * 3)), most: Math.max(cost * 4, Math.min(5_000, cost * 10)) };
}

/**
 * Follows a text that is being typed. If showing it takes long, it waits for a pause: whoever types must not wait for each letter,
 * and whoever reads can use the page in between. Another `source` is shown at once, and so is the next change after `showNow`.
 */
export function usePacedText(text: string, source?: string): { text: string; showNow: () => void } {
  const shown = useRef({ text, source });
  const cost = useRef(0);
  const isDue = useRef(false);
  /** When the first change arrived that isn't shown yet. */
  const waitingSince = useRef(0);
  const [, showAgain] = useReducer((n: number) => n + 1, 0);

  const startedAt = performance.now();
  if (isDue.current || cost.current < QUICK || shown.current.source !== source) {
    if (shown.current.text !== text) isDue.current = false;
    shown.current = { text, source };
  }
  const current = shown.current.text;

  // After the first paint, so that what the browser does is counted too.
  useEffect(() => {
    cost.current = performance.now() - startedAt;
  }, [current]);

  useEffect(() => {
    if (current === text) {
      waitingSince.current = 0;
      return;
    }
    const now = performance.now();
    waitingSince.current ||= now;
    const { pause, most } = patience(cost.current);
    const timer = setTimeout(() => {
      isDue.current = true;
      showAgain();
    }, Math.max(0, Math.min(pause, waitingSince.current + most - now)));
    return () => clearTimeout(timer);
  }, [text, current]);

  return { text: current, showNow: useCallback(() => void (isDue.current = true), []) };
}
