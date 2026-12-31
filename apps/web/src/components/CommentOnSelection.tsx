import React, { useEffect, useState, type RefObject } from "react";

const WIDTH = 180;

interface CommentOnSelectionProps {
  articleRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  /** How much of the top is under a bar. */
  covered?: number;
  onPick: (range: Range) => void;
}

/** A button next to the words of an article that somebody selected with a mouse, a finger or the keyboard. */
export const CommentOnSelection: React.FC<CommentOnSelectionProps> = ({ articleRef, scrollRef, covered = 0, onPick }) => {
  const [selection, setSelection] = useState<{ top: number; left: number; range: Range } | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const selected = window.getSelection();
      const article = articleRef.current;
      const isInArticle = selected?.rangeCount && article?.contains(selected.getRangeAt(0).commonAncestorContainer);
      if (!isInArticle || selected.toString().trim().length < 2) return setSelection(null);
      const range = selected.getRangeAt(0).cloneRange();
      const box = range.getBoundingClientRect();
      const frame = article!.offsetParent!.getBoundingClientRect();
      const screen = scrollRef.current!.getBoundingClientRect();
      const [top, bottom] = [screen.top + covered + 8, screen.bottom - 90];
      // Next to the end of the selection when its beginning is further up than the screen.
      const at = box.top - 36 >= top ? box.top - 36 : Math.min(bottom, Math.max(top, box.bottom + 8));
      setSelection({
        top: at - frame.top,
        left: Math.min(Math.max(8, frame.width - WIDTH), Math.max(8, box.left - frame.left)),
        range,
      });
    };
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(update, 120);
    };
    document.addEventListener("selectionchange", onChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
    };
  }, [articleRef, scrollRef, covered]);

  if (!selection) return null;
  return (
    <button
      type="button"
      data-atelier-pin="1"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onPick(selection.range);
        setSelection(null);
        window.getSelection()?.removeAllRanges();
      }}
      style={{ top: selection.top, left: selection.left }}
      className="absolute z-20 sp-btn sp-btn-solid shadow-sm"
    >
      Comment on selection
    </button>
  );
};
