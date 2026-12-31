import { useEffect } from "react";
import { isMac } from "./format.js";
import { keyName } from "./keyboard.js";

/** Has the web page on screen print itself. */
let printPage: (() => void) | null = null;

/** For a page in a frame. Around it, browsers only print what the frame shows. */
export function usePagePrinter(print: (() => void) | null): void {
  useEffect(() => {
    printPage = print;
    return () => {
      printPage = null;
    };
  }, [print]);
}

/** Prints what is on screen. Diagrams are drawn for paper before, because a browser that prints waits for nothing. */
export async function print(): Promise<void> {
  if (printPage) return printPage();
  const diagrams = [...document.querySelectorAll<HTMLElement>("[data-mermaid]")];
  if (diagrams.length > 0) {
    const { renderMermaid } = await import("./markdownEnhance.js");
    await Promise.allSettled(diagrams.map((el) => renderMermaid(decodeURIComponent(el.dataset.mermaid!), "light")));
  }
  window.print();
}

window.addEventListener("keydown", (e) => {
  if (keyName(e) !== "p" || !(isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
  e.preventDefault();
  void print();
});
