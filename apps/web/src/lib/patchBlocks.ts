import { matchItems } from "@atelier/shared";

/** What each block on a page was made from, apart from its line numbers: those change with every line added above. */
const sources = new WeakMap<Node, string>();

function linesIn(node: Node): Element[] {
  if (!(node instanceof Element)) return [];
  const inner = [...node.querySelectorAll("[data-line]")];
  return node.hasAttribute("data-line") ? [node, ...inner] : inner;
}

function readSource(node: Node): string {
  if (!(node instanceof Element)) return node.nodeValue ?? "";
  const numbered = linesIn(node).map((el) => [el, el.getAttribute("data-line")!] as const);
  for (const [el] of numbered) el.removeAttribute("data-line");
  const source = node.outerHTML;
  for (const [el, line] of numbered) el.setAttribute("data-line", line);
  return source;
}

/**
 * Shows new HTML in `root` by exchanging only the blocks that changed. What is selected in the others, or was drawn in or
 * added to them, stays.
 */
export function patchBlocks(root: Element, html: string): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = [...template.content.childNodes].filter((node) => node instanceof Element || node.nodeValue?.trim());
  for (const node of next) sources.set(node, readSource(node));

  const former = [...root.childNodes];
  const pairs = matchItems(
    former.map((node) => sources.get(node) ?? ""),
    next.map((node) => sources.get(node)!)
  );
  const kept = new Map(pairs.map(([i, j]) => [next[j]!, former[i]!]));
  const staying = new Set(kept.values());
  for (const node of former) if (!staying.has(node)) node.remove();

  let following = root.firstChild;
  for (const node of next) {
    const own = kept.get(node);
    if (!own) {
      root.insertBefore(node, following);
      continue;
    }
    const lines = linesIn(node);
    linesIn(own).forEach((el, i) => el.setAttribute("data-line", lines[i]!.getAttribute("data-line")!));
    following = own.nextSibling;
  }
}
