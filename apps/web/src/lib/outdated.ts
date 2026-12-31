import { PartError } from "./parts.js";
import { pause } from "./serverData.js";
import { recall, remember } from "./storage.js";

const RELOADED_FROM = "atelier_reloaded_from";
const RETRY_MS = 2_000;

/** The page the server sends now, or null when it can't be reached. */
async function loadStartPage(): Promise<string | null> {
  try {
    const res = await fetch("/", { cache: "no-store", signal: AbortSignal.timeout(3000) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/**
 * Whether loading the page again is likely to fix this error: part of the app is missing, or the tab was left open during
 * an upgrade, so the server no longer has its files. When the server can't be reached, `onUnreachable` is called and the
 * answer comes once it is back.
 */
export async function shouldReload(error: Error, onUnreachable: () => void): Promise<boolean> {
  const isPartMissing = error instanceof PartError;
  let start = await loadStartPage();
  if (start === null) {
    if (!isPartMissing) return false;
    onUnreachable();
    while (start === null) {
      await pause(RETRY_MS);
      start = await loadStartPage();
    }
    return true;
  }
  const own = document.querySelector('script[type="module"][src]')?.getAttribute("src");
  // Once per build, so a page that keeps failing never keeps reloading.
  if (!own || recall("sessionStorage", RELOADED_FROM) === own) return false;
  return (isPartMissing || !start.includes(own)) && remember("sessionStorage", RELOADED_FROM, own);
}
