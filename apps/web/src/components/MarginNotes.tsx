import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { quoteOf, type AnnotationThread, type PresenceActor } from "@atelier/shared";
import { shortActorLabel } from "../lib/actor.js";
import type { CurrentText } from "../lib/articleText.js";
import { layOutNotes, markStyles, markWords, type Box, type NotesLayout } from "../lib/notes.js";
import { blockFinder } from "../lib/readingAnchor.js";

const ROOM_FOR_NAMES = 96;
const DOT = 15;

interface NotesLayerProps {
  ref?: React.Ref<HTMLDivElement>;
  layout: NotesLayout | null;
  theme: "light" | "dark";
  pinNumbers?: Map<string, number>;
  activeAnnotationId?: string | null;
  onSelectAnnotation?: (id: string) => void;
  /** The pointer is on this comment. */
  onPoint: (id: string | null) => void;
}

/** Comments and people next to the text they are at. Nothing here takes up space in the text, so it never moves for them. */
export const NotesLayer: React.FC<NotesLayerProps> = ({
  ref,
  layout,
  theme,
  pinNumbers,
  activeAnnotationId,
  onSelectAnnotation,
  onPoint,
}) => {
  const { left, right, room, notes, bars } = layout ?? { left: 0, right: 0, room: 0, notes: [], bars: [] };
  const hasRoom = room >= ROOM_FOR_NAMES;
  return (
    <div ref={ref} data-noprint className="notes">
      <style>{markStyles(theme)}</style>
      {bars.map(({ id, color, top, height }) => (
        <span key={id} className="notes-bar" style={{ top, height, left: Math.max(1, left - 12), background: color }} />
      ))}
      {notes.map(({ id, y, color, annotation, actor }) => {
        const size = hasRoom ? "" : "is-small";
        const style = {
          top: y,
          left: hasRoom ? right + 14 : right + (room - DOT) / 2,
          "--pin-color": color,
          "--actor-color": color,
        };
        if (actor) {
          return (
            <span
              key={id}
              style={style}
              title={`${actor.label}${actor.status ? ` — ${actor.status}` : ""}`}
              className={`note obs-presence-pill ${size}`}
            >
              <span className="obs-presence-dot" />
              {hasRoom && shortActorLabel(actor.label)}
            </span>
          );
        }
        const { authorLabel, body, replies } = annotation!;
        return (
          <button
            key={id}
            type="button"
            data-atelier-pin="1"
            data-ann-id={id}
            style={style}
            title={`${authorLabel}: ${body.slice(0, 140)}`}
            onClick={(e) => {
              e.stopPropagation();
              onSelectAnnotation?.(id);
            }}
            onPointerEnter={() => onPoint(id)}
            onPointerLeave={() => onPoint(null)}
            className={`note obs-ann-pill ${size} ${id === activeAnnotationId ? "is-active" : ""}`}
          >
            <span className="obs-ann-pill-dot">{pinNumbers?.get(id) ?? "·"}</span>
            {hasRoom && (
              <span className="obs-ann-pill-who">
                {shortActorLabel(authorLabel)}
                {replies.length > 0 && ` +${replies.length}`}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

interface MarginNotesProps extends Omit<NotesLayerProps, "ref" | "layout" | "onPoint"> {
  articleRef: RefObject<HTMLElement | null>;
  articleText: CurrentText;
  annotations: AnnotationThread[];
  /** Everybody who is here, for the colours of their comments. */
  presence?: PresenceActor[];
  /** The others who are in this document. */
  others: PresenceActor[];
}

/** The notes of a rendered document, and the marks on the words they are about. */
export const MarginNotes: React.FC<MarginNotesProps> = ({
  articleRef,
  articleText: { version, read },
  annotations,
  presence,
  others,
  ...props
}) => {
  const { activeAnnotationId } = props;
  const layerRef = useRef<HTMLDivElement>(null);
  const [pointedId, setPointedId] = useState<string | null>(null);
  const [layout, setLayout] = useState<NotesLayout | null>(null);

  const places = useMemo(() => {
    if (!version) return [];
    return annotations
      .filter((it) => it.status === "open" || it.id === activeAnnotationId)
      .map((annotation) => ({ annotation, place: annotation.anchor.quote ? read().find(quoteOf(annotation.anchor)) : null }));
  }, [version, read, annotations, activeAnnotationId]);

  useLayoutEffect(() => {
    const words = places.flatMap(({ annotation, place }) => {
      if (!place || place.from === place.to) return [];
      const isActive = annotation.id === activeAnnotationId || annotation.id === pointedId;
      return { annotation, range: read().rangeOf(place), isActive };
    });
    markWords(words, presence);
  }, [places, presence, activeAnnotationId, pointedId, read]);
  useEffect(() => () => markWords([]), []);

  const measure = () => {
    const article = articleRef.current!;
    let find: ReturnType<typeof blockFinder> | undefined;
    const blockForLine = (line: number) => (find ??= blockFinder(article))(line);
    const boxOf = ({ annotation: { anchor }, place }: (typeof places)[number]): Box | undefined => {
      if (place) return read().boxOf(place);
      // About a picture without a name.
      return !anchor.quote && anchor.line ? blockForLine(anchor.line)?.getBoundingClientRect() : undefined;
    };
    const comments = places.flatMap((it) => {
      const box = it.annotation.status === "open" && boxOf(it);
      return box ? [{ annotation: it.annotation, box }] : [];
    });
    const people = others.flatMap((actor) => {
      const { activeLine, activeSection } = actor;
      const block = activeLine ? blockForLine(activeLine) : headingOf(article, activeSection);
      const box = block?.getBoundingClientRect();
      return box?.height ? [{ actor, box }] : [];
    });
    setLayout(layOutNotes(article, layerRef.current!.getBoundingClientRect(), comments, people, presence));
  };
  useLayoutEffect(measure, [places, presence, others]);

  const latest = useRef(measure);
  latest.current = measure;
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(articleRef.current!);
    return () => observer.disconnect();
  }, [articleRef]);

  return <NotesLayer {...props} ref={layerRef} layout={layout} onPoint={setPointedId} />;
};

/** The heading of the part that somebody has on screen. */
function headingOf(article: HTMLElement, name?: string): Element | undefined {
  const section = name?.trim().toLowerCase();
  if (!section) return;
  return [...article.querySelectorAll("h1, h2, h3, h4")].find((it) => it.textContent!.toLowerCase().includes(section));
}
