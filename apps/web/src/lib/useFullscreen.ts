import { useEffect, useState } from "react";

/** Shows a part of the page on the whole screen. `toggle` is missing where a browser can't do that, such as on an iPhone. */
export function useFullscreen(part: () => Element | null): { isFullscreen: boolean; toggle?: () => void } {
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  const toggle = () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : part()?.requestFullscreen();
    change?.catch(() => {});
  };
  return { isFullscreen, toggle: document.fullscreenEnabled ? toggle : undefined };
}
