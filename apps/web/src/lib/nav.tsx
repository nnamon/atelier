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
}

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
  const embedMode = params.get("embed") === "1";
  const [, section, rawSlug] = path.match(/^\/(a|s|p)\/([^/]+)$/) ?? [];

  if (section && rawSlug) {
    const slug = safeDecode(rawSlug);
    if (section === "p") return { route: { name: "project", slug }, embedMode };
    if (section === "a") {
      return { route: { name: "studio", idOrSlug: slug, threadId: params.get("thread") ?? undefined }, embedMode };
    }
    const v = params.get("v");
    const version = v && Number.isFinite(Number(v)) ? Number(v) : undefined;
    return { route: { name: "share", slug, version }, embedMode };
  }

  const view = (["all", "inbox", "starred", "trash"] as const).find((v) => path === `/${v}`) ?? "home";
  return { route: { name: "workspace", view }, embedMode };
}

let current = parse();
const listeners = new Set<() => void>();
const refresh = () => {
  current = parse();
  for (const l of listeners) l();
};
window.addEventListener("popstate", refresh);

/** Keeps `?embed=1` sticky so a side-browser session never falls out of compact mode. */
export function withEmbed(to: string): string {
  if (!current.embedMode || to.includes("embed=")) return to;
  const [beforeHash, hash] = to.split("#");
  return `${beforeHash}${beforeHash!.includes("?") ? "&" : "?"}embed=1${hash ? `#${hash}` : ""}`;
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const url = withEmbed(to);
  if (opts.replace) window.history.replaceState({}, "", url);
  else window.history.pushState({ inApp: true }, "", url);
  refresh();
}

/** Browser-back when we came from inside the app (keeps the library's scroll), otherwise go to `fallback`. */
export function goBack(fallback: string): void {
  if (window.history.state?.inApp) window.history.back();
  else navigate(fallback);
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
