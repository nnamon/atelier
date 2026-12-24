const RELOADED_FROM = "atelier_reloaded_from";

/**
 * Whether this tab was left open during an upgrade, so it asks for files the server no longer has and a reload fixes it.
 * True at most once per build, so a page that keeps failing never keeps reloading.
 */
export async function isOutdated(): Promise<boolean> {
  const own = document.querySelector('script[type="module"][src]')?.getAttribute("src");
  if (!own || sessionStorage.getItem(RELOADED_FROM) === own) return false;
  try {
    const res = await fetch("/", { cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (!res.ok || (await res.text()).includes(own)) return false;
  } catch {
    return false;
  }
  sessionStorage.setItem(RELOADED_FROM, own);
  return true;
}
