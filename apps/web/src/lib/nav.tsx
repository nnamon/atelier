import React, { useSyncExternalStore } from "react";

export type WorkspaceView = "home" | "all" | "inbox" | "starred" | "trash";

export type Route =
  | { name: "workspace"; view: WorkspaceView }
  | { name: "project"; slug: string }
  | { name: "studio"; idOrSlug: string; threadId?: string }
  | { name: "share"; slug: string; version?: number };

export interface Location {
  route: Route;
  embedMode: boolean;
  /** The current step in the tab's history. */
  step: string;
}

/** What is kept with each step in the tab's history. */
interface Step {
  key: string;
  /** Whether the step before it is also this app. */
  inApp?: boolean;
  /** How many steps before it are jumps within the same page. */
  jumps?: number;
}

/** The part of the browser's Navigation API used here, which TypeScript doesn't know yet. */
interface Navigation {
  currentEntry: { index: number };
  entries(): Array<{ key: string }>;
  traverseTo(key: string): unknown;
}

const newKey = () => Math.random().toString(36).slice(2);
const currentStep = (): Step => window.history.state;
if (!window.history.state?.key) window.history.replaceState({ ...window.history.state, key: newKey() }, "");
export const entryKey = () => currentStep().key;

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parse(): Location {
  const path = window.location.pathname.replace(/\/+$/, "");
  const params = new URLSearchParams(window.location.search);
  const common = { embedMode: params.get("embed") === "1", step: currentStep().key };
  const [, section, rawSlug] = path.match(/^\/(a|s|p)\/([^/]+)$/) ?? [];

  if (section && rawSlug) {
    const slug = safeDecode(rawSlug);
    if (section === "p") return { ...common, route: { name: "project", slug } };
    if (section === "a") {
      return { ...common, route: { name: "studio", idOrSlug: slug, threadId: params.get("thread") ?? undefined } };
    }
    const v = params.get("v");
    const version = v && Number.isFinite(Number(v)) ? Number(v) : undefined;
    return { ...common, route: { name: "share", slug, version } };
  }

  const view = (["all", "inbox", "starred", "trash"] as const).find((v) => path === `/${v}`) ?? "home";
  return { ...common, route: { name: "workspace", view } };
}

let current = parse();
const listeners = new Set<() => void>();
const refresh = () => {
  current = parse();
  for (const l of listeners) l();
};
window.addEventListener("popstate", () => {
  // A changed `#part` in the address bar makes a step that nobody has given a key yet.
  if (!window.history.state?.key) window.history.replaceState({ key: newKey() }, "");
  refresh();
});

const leaveListeners = new Set<() => void>();
/** Runs `fn` while the current step in the history is still the one somebody is about to leave. */
export function onLeave(fn: () => void): () => void {
  leaveListeners.add(fn);
  return () => void leaveListeners.delete(fn);
}
const beforeLeaving = () => leaveListeners.forEach((fn) => fn());
window.addEventListener("pagehide", beforeLeaving);

/** Keeps `?embed=1` sticky so a side-browser session never falls out of compact mode. */
export function withEmbed(to: string): string {
  if (!current.embedMode || to.includes("embed=")) return to;
  const [beforeHash, hash] = to.split("#");
  return `${beforeHash}${beforeHash!.includes("?") ? "&" : "?"}embed=1${hash ? `#${hash}` : ""}`;
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const url = withEmbed(to);
  beforeLeaving();
  if (opts.replace) window.history.replaceState({ ...currentStep(), key: newKey() } satisfies Step, "", url);
  else window.history.pushState({ key: newKey(), inApp: true } satisfies Step, "", url);
  refresh();
}

/** Makes Back return from a jump to `#part` of the page. Returns false when the address names that part already. */
export function addJump(hash: string): boolean {
  const url = new URL(hash, window.location.href).href;
  if (url === window.location.href) return false;
  beforeLeaving();
  const { inApp, jumps = 0 } = currentStep();
  window.history.pushState({ key: newKey(), inApp, jumps: jumps + 1 } satisfies Step, "", url);
  refresh();
  return true;
}

/** Leaves the page for the one it was opened from, whatever happened on it. Goes to `fallback` if that isn't this app. */
export function goBack(fallback: string): void {
  const { inApp, jumps = 0 } = currentStep();
  if (!inApp) return navigate(fallback);
  // Artifacts can add steps of their own to `history`. Only `navigation` leaves those out.
  const { navigation } = window as { navigation?: Navigation };
  const from = navigation?.entries()[navigation.currentEntry.index - jumps - 1];
  if (from) navigation!.traverseTo(from.key);
  else window.history.go(-jumps - 1);
}

export function useLocation(): Location {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current
  );
}

export const studioPath = (slug: string) => `/a/${encodeURIComponent(slug)}`;
export const projectPath = (slug: string) => `/p/${encodeURIComponent(slug)}`;

/** Same-origin anchor: plain clicks navigate in-app, modified clicks keep browser behaviour. */
export const Link: React.FC<React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }> = ({
  to,
  onClick,
  children,
  ...rest
}) => (
  <a
    {...rest}
    href={withEmbed(to)}
    onClick={(e) => {
      onClick?.(e);
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate(to);
    }}
  >
    {children}
  </a>
);
