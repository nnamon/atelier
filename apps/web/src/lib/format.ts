import type { ArtifactKind } from "@atelier/shared";

export const KIND_LABEL: Record<ArtifactKind, string> = {
  markdown: "Doc",
  react: "React",
  html: "HTML",
  deck: "Deck",
  mermaid: "Diagram",
  svg: "SVG",
  "3d": "3D",
};

export function relativeTime(iso: string): string {
  const then = new Date(iso);
  const sec = Math.max(0, Math.round((Date.now() - then.getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d ago`;
  return then.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: then.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

const names = new Intl.Collator(undefined, { numeric: true });
/** In the order that people expect, with `p2.png` before `p10.png`. */
export const byName = <T>(items: T[], nameOf: (item: T) => string): T[] =>
  [...items].sort((a, b) => names.compare(nameOf(a), nameOf(b)));

export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl ";
