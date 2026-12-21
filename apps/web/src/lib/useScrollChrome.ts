import { useCallback, useEffect, useRef, useState } from "react";

interface UseScrollChromeOptions {
  /** Force chrome visible (e.g. annotate mode, open drawer, modal, historical view) */
  pinned: boolean;
  /** Reset visibility whenever route / view changes */
  resetKey?: string;
}

/**
 * Safari / Reader-style scroll-direction hook:
 * - Hides overlay header/footer bars after scrolling down > 48px past top
 * - Reveals on deliberate upward scroll (> 44px), reaching top (<= 24px), or hovering top edge
 * - Ignores top/bottom iOS rubber-band overscroll bounce so stopping at any reading position never jitters
 * - Paired exclusively with GPU-composited transform overlays (0px layout shift)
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
    (scrollTop: number, maxScrollTop?: number, silent = false) => {
      if (silent) {
        lastScrollTop.current = Math.max(0, scrollTop);
        accumDelta.current = 0;
        return;
      }

      if (pinned) {
        setHidden(false);
        lastScrollTop.current = Math.max(0, scrollTop);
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

      // Ignore iOS/macOS elastic bottom overscroll bounce so stopping at bottom never flashes chrome
      if (maxScrollTop !== undefined && maxScrollTop > 0 && scrollTop >= maxScrollTop - 10) {
        lastScrollTop.current = Math.min(scrollTop, maxScrollTop);
        accumDelta.current = 0;
        return;
      }

      const delta = scrollTop - lastScrollTop.current;
      lastScrollTop.current = scrollTop;

      // Ignore momentum settling during transition cooldown
      if (now < cooldownUntil.current) return;

      if (scrollTop <= 24) {
        setHidden(false);
        accumDelta.current = 0;
        return;
      }

      if (Math.abs(delta) < 1.5) return;

      // Direction changed -> reset accumulator
      if ((delta > 0 && accumDelta.current < 0) || (delta < 0 && accumDelta.current > 0)) {
        accumDelta.current = delta;
      } else {
        accumDelta.current += delta;
      }

      if (accumDelta.current > 48 && scrollTop > 72) {
        setHidden(true);
        accumDelta.current = 0;
        cooldownUntil.current = now + 320;
      } else if (accumDelta.current < -44) {
        setHidden(false);
        accumDelta.current = 0;
        cooldownUntil.current = now + 320;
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
