import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ArtifactSummary } from "@atelier/shared";
import { api, type ArtifactPreview } from "../../lib/api.js";
import { sanitizeSvg, splitFrontmatter, splitMarkdownSlides } from "../../lib/markdown.js";
import { renderMermaid, useRenderedMarkdown } from "../../lib/markdownEnhance.js";
import { KIND_LABEL } from "../../lib/format.js";

const FRAME_W = 1280;
const FRAME_H = 800;

const cache = new Map<string, ArtifactPreview>();
let running = 0;
const waiting: Array<() => void> = [];

/** Bundling a preview costs server CPU, so a large library loads a few at a time. */
async function loadPreview(id: string, theme: "light" | "dark", key: string): Promise<ArtifactPreview> {
  const hit = cache.get(key);
  if (hit) return hit;
  if (running >= 3) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    const preview = await api.getPreview(id, theme);
    if (cache.size > 80) cache.delete(cache.keys().next().value!);
    cache.set(key, preview);
    return preview;
  } finally {
    running--;
    waiting.shift()?.();
  }
}

const TextThumb: React.FC<{ markdown: string }> = ({ markdown }) => {
  const html = useRenderedMarkdown(markdown);
  return <article className="swiss-prose" dangerouslySetInnerHTML={{ __html: html }} />;
};

const SvgThumb: React.FC<{ svg: string }> = ({ svg }) => (
  // As an <img>, the SVG cannot script or reach the page.
  <img
    alt=""
    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
    className="w-full h-full object-contain p-3"
  />
);

const MermaidThumb: React.FC<{ code: string; theme: "light" | "dark" }> = ({ code, theme }) => {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    renderMermaid(code, theme).then(
      (out) => live && setSvg(out),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [code, theme]);
  return svg ? <SvgThumb svg={svg} /> : null;
};

/** Live miniature of an artifact. Mounted only near the viewport so offscreen cards cost nothing. */
export const Thumbnail: React.FC<{ artifact: ArtifactSummary; theme: "light" | "dark" }> = ({ artifact, theme }) => {
  const ref = useRef<HTMLDivElement>(null);
  const key = `${artifact.id}:${artifact.latestVersion}:${theme}`;
  const [near, setNear] = useState(false);
  const [width, setWidth] = useState(0);
  const [preview, setPreview] = useState<ArtifactPreview | null>(() => cache.get(key) ?? null);
  const [painted, setPainted] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current!;
    setWidth(el.clientWidth);
    const resize = new ResizeObserver(() => setWidth(el.clientWidth));
    resize.observe(el);
    const visible = new IntersectionObserver(([entry]) => setNear(entry!.isIntersecting), { rootMargin: "500px" });
    visible.observe(el);
    return () => {
      resize.disconnect();
      visible.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!near) return;
    let live = true;
    // The previous version stays on screen until the new one is ready.
    loadPreview(artifact.id, theme, key).then(
      (p) => live && setPreview(p),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [near, key, artifact.id, theme]);

  const show = near && preview && width > 0;
  const entryIsDeck = artifact.kind === "deck";
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="relative w-full aspect-[16/10] overflow-hidden bg-[var(--bg-subtle)] border-b border-[var(--border)] pointer-events-none select-none"
    >
      <span className="absolute inset-0 grid place-items-center mono text-[11px] text-[var(--fg-muted)]">
        {KIND_LABEL[artifact.kind]}
      </span>
      {show && preview.type === "html" && (
        <iframe
          title=""
          tabIndex={-1}
          sandbox="allow-scripts"
          srcDoc={preview.html}
          onLoad={() => setPainted(true)}
          style={{
            width: FRAME_W,
            height: FRAME_H,
            transform: `scale(${width / FRAME_W})`,
            opacity: painted ? 1 : 0,
          }}
          className="absolute top-0 left-0 origin-top-left border-0 bg-[var(--bg)] transition-opacity duration-200"
        />
      )}
      {show && preview.type === "text" && (
        <div className="absolute inset-0 bg-[var(--bg)]">
          {artifact.kind === "svg" ? (
            <SvgThumb svg={sanitizeSvg(preview.content)} />
          ) : artifact.kind === "mermaid" ? (
            <MermaidThumb code={preview.content} theme={theme} />
          ) : (
            <div
              className={`sp-thumb-prose ${entryIsDeck ? "h-[400px] flex flex-col justify-center" : ""}`}
              style={{ transform: `scale(${width / 640})` }}
            >
              <TextThumb markdown={entryIsDeck ? splitMarkdownSlides(preview.content)[0]! : splitFrontmatter(preview.content).body} />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
