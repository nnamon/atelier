import { decodeName } from "@atelier/shared";
import type { MouseEvent } from "react";
import { toast } from "../components/ui.js";
import { copyText } from "./clipboard.js";
import { navigate } from "./nav.js";

interface TextClickOptions {
  /** On a public page, where links don't lead into the studio. */
  isPublic: boolean;
  /** Somebody follows a link to a heading. `isAnchor` if it is the one next to that heading. */
  onJump: (slug: string, isAnchor: boolean) => void;
}

/** What a click does in a rendered text: it copies some code, or follows a link. Returns whether there was anything to do. */
export function handleTextClick(e: MouseEvent, { isPublic, onJump }: TextClickOptions): boolean {
  const target = e.target as Element;
  const copy = target.closest(".md-copy");
  if (copy) {
    const code = copy.closest(".md-code")?.querySelector("code")?.textContent ?? "";
    void copyText(code.replace(/\n$/, "")).then((ok) => toast(ok ? "Copied code" : "Your browser blocked the clipboard", { error: !ok }));
    return true;
  }

  const link = target.closest<HTMLAnchorElement>("a[href]");
  if (!link) return false;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return true;
  const href = link.getAttribute("href")!;
  if (href.startsWith("#")) {
    e.preventDefault();
    onJump(decodeName(href.slice(1)), link.classList.contains("md-anchor"));
    return true;
  }
  const url = new URL(link.href, location.href);
  if (!isPublic && url.origin === location.origin && /^\/[ap]\//.test(url.pathname) && link.target !== "_blank") {
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  }
  return true;
}
