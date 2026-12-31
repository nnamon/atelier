/** The properties (YAML) at the start of a document. */
export const PROPERTIES = /^---[ \t]*\n((?:[ \t]*#.*\n|[ \t]*\n)*[\w-]+[ \t]*:[\s\S]*?)\n---[ \t]*(?:\n|$)/;

export interface Slide {
  text: string;
  /** Where it starts in the deck. */
  line: number;
}

/** The slides of a deck. A line of dashes ends a slide, unless it belongs to code or to the properties of the deck. */
export function slidesOf(deck: string): Slide[] {
  const text = deck.replace(/\r\n/g, "\n");
  const properties = PROPERTIES.exec(text)?.[0].trimEnd();
  const lines = text.split("\n");
  const slides: Slide[] = [];
  let start = properties ? properties.split("\n").length : 0;
  let fence = "";
  const endAt = (end: number) => {
    while (start < end && !lines[start]!.trim()) start++;
    if (start < end) slides.push({ text: lines.slice(start, end).join("\n").trimEnd(), line: start + 1 });
    start = end + 1;
  };
  for (let i = start; i < lines.length; i++) {
    const [, mark, info = ""] = lines[i]!.match(/^[\s>]*(`{3,}(?!.*`)|~{3,})(.*)$/) ?? [];
    if (fence) {
      if (mark?.startsWith(fence) && !info.trim()) fence = "";
    } else if (mark) fence = mark;
    else if (/^\s*-{3,}\s*$/.test(lines[i]!)) endAt(i);
  }
  endAt(lines.length);
  return slides;
}
