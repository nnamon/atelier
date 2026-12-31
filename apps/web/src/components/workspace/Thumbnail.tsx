import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { slidesOf, type ArtifactKind, type ArtifactSummary } from "@atelier/shared";
import { Atom, Box, CodeXml, FileText, Presentation, Shapes, Workflow, type LucideIcon } from "lucide-react";
import { api } from "../../lib/api.js";
import { splitFrontmatter } from "../../lib/markdown.js";
import { useRenderedMarkdown } from "../../lib/markdownEnhance.js";

const KIND_ICON: Record<ArtifactKind, LucideIcon> = {
  markdown: FileText,
  react: Atom,
  html: CodeXml,
  deck: Presentation,
  mermaid: Workflow,
  svg: Shapes,
  "3d": Box,
};

const isMarkdown = ({ kind, entryFile }: ArtifactSummary) =>
  kind === "markdown" || (kind === "deck" && !/\.(tsx|ts|jsx|js)$/i.test(entryFile));

/** The newest version comes first: most artifacts look much the same in either theme. */
export function pictureUrl({ previews }: Pick<ArtifactSummary, "previews">, theme: "light" | "dark"): string | undefined {
  const isTheme = (p: { theme: string }) => Number(p.theme === theme);
  return [...previews].sort((a, b) => b.version - a.version || isTheme(b) - isTheme(a))[0]?.url;
}

const excerpts = new Map<string, Promise<string>>();
function loadExcerpt(id: string, version: number): Promise<string> {
  const key = `${id}:${version}`;
  let excerpt = excerpts.get(key);
  if (!excerpt) {
    excerpt = api.getExcerpt(id).then((r) => r.content);
    excerpt.catch(() => excerpts.delete(key));
    if (excerpts.size > 300) excerpts.delete(excerpts.keys().next().value!);
    excerpts.set(key, excerpt);
  }
  return excerpt;
}

const Prose: React.FC<{ markdown: string }> = ({ markdown }) => {
  const html = useRenderedMarkdown(markdown);
  return <article className="swiss-prose" dangerouslySetInnerHTML={{ __html: html }} />;
};

/** The opening of a text artifact as a miniature page, fetched when its card first comes near the screen. */
const TextThumb: React.FC<{ artifact: ArtifactSummary }> = ({ artifact }) => {
  const { id, kind, latestVersion } = artifact;
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [isNear, setNear] = useState(false);
  const [markdown, setMarkdown] = useState("");

  useLayoutEffect(() => {
    const el = ref.current!;
    const resize = new ResizeObserver(() => setWidth(el.clientWidth));
    resize.observe(el);
    const near = new IntersectionObserver(
      ([entry]) => {
        if (!entry!.isIntersecting) return;
        setNear(true);
        near.disconnect();
      },
      { rootMargin: "500px" }
    );
    near.observe(el);
    return () => {
      resize.disconnect();
      near.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!isNear) return;
    let live = true;
    loadExcerpt(id, latestVersion).then(
      (text) => live && setMarkdown(kind === "deck" ? (slidesOf(text)[0]?.text ?? "") : splitFrontmatter(text).body),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [isNear, id, kind, latestVersion]);

  return (
    <div ref={ref} className="absolute inset-0 bg-[var(--bg)] [content-visibility:auto]">
      <div
        className={`sp-thumb-prose ${kind === "deck" ? "h-[400px] flex flex-col justify-center-safe" : ""}`}
        style={{ transform: `scale(${width / 640})` }}
      >
        {markdown && <Prose markdown={markdown} />}
      </div>
    </div>
  );
};

/**
 * What a library card shows. Never the artifact itself: a page of cards has to stay as light as a page of images,
 * so artifacts that run code show the picture stored the last time somebody opened them.
 */
export const Thumbnail: React.FC<{ artifact: ArtifactSummary; theme: "light" | "dark" }> = ({ artifact, theme }) => {
  const [brokenUrl, setBrokenUrl] = useState<string>();
  const url = pictureUrl(artifact, theme);
  const Icon = KIND_ICON[artifact.kind];
  return (
    <div
      aria-hidden="true"
      className="relative w-full aspect-[16/10] overflow-hidden bg-[var(--bg-subtle)] border-b border-[var(--border)] pointer-events-none select-none"
    >
      {url && url !== brokenUrl ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBrokenUrl(url)}
          className="absolute inset-0 w-full h-full object-cover object-top"
        />
      ) : isMarkdown(artifact) ? (
        <TextThumb artifact={artifact} />
      ) : (
        <span className="absolute inset-0 grid place-content-center justify-items-center gap-2 text-[11.5px] text-[var(--fg-muted)]">
          <Icon size={20} strokeWidth={1.5} />
          No preview yet
        </span>
      )}
    </div>
  );
};
