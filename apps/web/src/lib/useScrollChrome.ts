import { useCallback, useEffect, useRef, useState } from "react";

interface UseScrollChromeOptions {
  /** Force chrome visible (e.g. annotate mode, open drawer, modal, historical view) */
  pinned: boolean;
  /** Reset visibility whenever route / view changes */
  resetKey?: string;
}

/**
 * Safari / Reader-style scroll-direction hook:
 * - Hides anchored header/footer bars after scrolling down > 36px past top
 * - Reveals immediately on scrolling up > 14px, reaching top (<= 24px), or hovering top edge
 * - Zero layout shift when paired with absolute/fixed transform transitions
 */
export function useScrollChrome({ pinned, resetKey }: UseScrollChromeOptions) {
  const [hidden, setHidden] = useState(false);
  const lastScrollTop = useRef(0);
  const accumDelta = useRef(0);
  const cooldownUntil = useRef(0);

  useEffect(() => {
    setHidden(false);
    lastScrollTop.current = 0;
    accumDelta.current = 0;
    cooldownUntil.current = 0;
  }, [resetKey]);

  useEffect(() => {
    if (pinned) {
      setHidden(false);
    }
  }, [pinned]);

  // Desktop ergonomics: moving mouse to the top 14px edge reveals chrome immediately
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.clientY <= 14) {
        setHidden(false);
        accumDelta.current = 0;
      }
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => window.removeEventListener("pointermove", onPointerMove);
  }, []);

  const reportScroll = useCallback(
    (scrollTop: number) => {
      if (pinned) {
        setHidden(false);
        lastScrollTop.current = scrollTop;
        accumDelta.current = 0;
        return;
      }

      const now = Date.now();

      if (scrollTop <= 0) {
        setHidden(false);
        lastScrollTop.current = 0;
        accumDelta.current = 0;
        return;
      }

      const delta = scrollTop - lastScrollTop.current;
      lastScrollTop.current = scrollTop;

      // Ignore scroll-clamp feedback during header transition cooldown & tiny rubber-band jitter
      if (now < cooldownUntil.current) return;

      if (scrollTop <= 24) {
        setHidden(false);
        accumDelta.current = 0;
        return;
      }

      if (Math.abs(delta) < 1) return;

      // Direction changed -> reset accumulator
      if ((delta > 0 && accumDelta.current < 0) || (delta < 0 && accumDelta.current > 0)) {
        accumDelta.current = delta;
      } else {
        accumDelta.current += delta;
      }

      if (accumDelta.current > 36 && scrollTop > 56) {
        setHidden(true);
        accumDelta.current = 0;
        cooldownUntil.current = now + 280;
      } else if (accumDelta.current < -14) {
        setHidden(false);
        accumDelta.current = 0;
        cooldownUntil.current = now + 280;
      }
    },
    [pinned]
  );

  const reveal = useCallback(() => {
    setHidden(false);
    accumDelta.current = 0;
  }, []);

  return {
    chromeVisible: pinned || !hidden,
    reportScroll,
    reveal,
  };
}
