import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { addJump, entryKey, onLeave, useLocation } from "./nav.js";
import { openingPlace, placeOfStep, savePlace } from "./places.js";
import type { ReadingAnchor, ReadingPlace } from "./readingAnchor.js";

/** A heading or footnote to go to. */
export interface Part {
  slug: string;
  /** Opened with a link to it, rather than followed from elsewhere in the document. */
  isOpening: boolean;
  nonce: number;
}

interface Target {
  /** The document this is a place in. */
  subject: string | null;
  anchor: ReadingAnchor | null;
  part: Part | null;
}

let lastNonce = 0;
const SAVE_MS = 200;

/** The heading or footnote that the address names. */
export function partInAddress(): string {
  const raw = window.location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Where somebody is in a document. The place goes along from one view of it to another, and it is returned to after Back,
 * after a reload, and when the document is opened again.
 */
export function useReadingPlace(subject: string | null) {
  const { step } = useLocation();
  const [target, setTarget] = useState<Target>({ subject, anchor: null, part: null });
  const capture = useRef<(() => ReadingPlace | null) | null>(null);
  const opened = useRef<string | null>(null);
  const timer = useRef(0);

  const goTo = (place: ReadingPlace) => setTarget({ subject, anchor: { ...place, nonce: ++lastNonce }, part: null });
  const goToPart = (slug: string, isOpening: boolean) =>
    setTarget({ subject, anchor: null, part: { slug, isOpening, nonce: ++lastNonce } });
  const { anchor, part } = target.subject === subject ? target : { anchor: null, part: null };

  // Before the first paint, so that a document never shows its beginning first.
  useLayoutEffect(() => {
    if (!subject) return;
    const isOpening = opened.current !== subject;
    opened.current = subject;
    const place = isOpening ? openingPlace<ReadingPlace>(subject) : placeOfStep<ReadingPlace>(subject);
    if (place) goTo(place);
    else if (window.location.hash) goToPart(partInAddress(), isOpening);
  }, [subject, step]);

  const save = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = 0;
    const place = subject && capture.current?.();
    if (place) savePlace(subject, place);
  }, [subject]);
  useEffect(() => onLeave(save), [save]);

  return {
    anchor,
    part,
    /** Each view of the document tells here how to find out where it is. */
    registerCapture: useCallback((fn: (() => ReadingPlace | null) | null) => {
      capture.current = fn;
    }, []),
    onScroll: useCallback(() => {
      const from = entryKey();
      timer.current ||= window.setTimeout(() => {
        timer.current = 0;
        if (from === entryKey()) save();
      }, SAVE_MS);
    }, [save]),
    /** Call before another view takes over. */
    carryOver: useCallback(() => {
      const place = capture.current?.();
      if (place) goTo(place);
    }, [subject]),
    /** Goes to a part of the document. Back returns from there. */
    jump: useCallback((slug: string) => {
      if (!addJump(`#${slug}`)) goToPart(slug, false);
    }, [subject]),
  };
}
