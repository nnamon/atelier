import React, { useEffect, useMemo, useState } from "react";
import { ATELIER_VERSION } from "@atelier/shared";
import { Check, Code2, Copy, Download, Eye, Maximize2, Minimize2, Moon, Sun } from "lucide-react";
import { api } from "../lib/api.js";
import { copyText } from "../lib/clipboard.js";
import { useScrollChrome } from "../lib/useScrollChrome.js";
import { urlResolver } from "../lib/markdown.js";
import { lazyPart } from "../lib/parts.js";
import { useServerData } from "../lib/serverData.js";
import { Centered, Unreachable } from "../components/ui.js";

const MarkdownView = lazyPart(() => import("../components/MarkdownView.js").then((m) => m.MarkdownView));
const DeckView = lazyPart(() => import("../components/DeckView.js").then((m) => m.DeckView));
const DiagramView = lazyPart(() => import("../components/DiagramView.js").then((m) => m.DiagramView));
const SandboxView = lazyPart(() => import("../components/SandboxView.js").then((m) => m.SandboxView));

interface PublicSharePageProps {
  slug: string;
  version?: number;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

export const PublicSharePage: React.FC<PublicSharePageProps> = ({
  slug,
  version,
  theme,
  onToggleTheme,
}) => {
  const { data: artifact, error, isUnreachable } = useServerData(() => api.getPublicArtifact(slug, version), [slug, version]);
  const [showSource, setShowSource] = useState(false);
  const [activeSourceFile, setActiveSourceFile] = useState<string | null>(null);
  const [copiedSource, setCopiedSource] = useState(false);
  const [slideIndex, setSlideIndex] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const { chromeVisible, reportScroll } = useScrollChrome({
    pinned: showSource,
    resetKey: slug,
  });

  useEffect(() => {
    if (artifact) document.title = `${artifact.title} — Navuln Atelier`;
    return () => {
      document.title = "Navuln Atelier";
    };
  }, [artifact?.title]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  };

  const resolveUrl = useMemo(
    () => urlResolver(artifact?.assets ?? [], artifact?.projectFiles ?? []),
    [artifact?.assets, artifact?.projectFiles]
  );

  if (isUnreachable) return <Unreachable />;

  if (error) {
    return (
      <Centered>
        <div className="text-[15px] font-semibold text-[var(--fg)]">This page isn't available</div>
        <div>The link may be wrong, or its owner stopped sharing it.</div>
      </Centered>
    );
  }

  if (!artifact) return null;

  const filePaths = Object.keys(artifact.files).sort();
  const entryContent = artifact.files[artifact.entryFile] ?? Object.values(artifact.files)[0] ?? "";
  const sourceFile = activeSourceFile !== null && artifact.files[activeSourceFile] !== undefined ? activeSourceFile : artifact.entryFile;
  const selectedSource = artifact.files[sourceFile] ?? entryContent;
  const isMarkdown = artifact.kind === "markdown";
  const isMarkdownDeck =
    artifact.kind === "deck" && !/\.(tsx|ts|jsx|js)$/i.test(artifact.entryFile);
  const isDiagram = artifact.kind === "mermaid" || artifact.kind === "svg";
  const exportHref = `/api/public/artifacts/${encodeURIComponent(artifact.slug)}/export/html?theme=${theme}${
    version !== undefined ? `&v=${version}` : ""
  }`;

  return (
    <div className="relative w-full h-full flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden pt-safe pb-safe">
      {/* Whisper-quiet safe-area-aware corner bar — auto-hides on scroll-down */}
      <div
        data-noprint
        style={{ top: "calc(env(safe-area-inset-top, 0px) + 8px)" }}
        className={`fixed right-2.5 z-30 inline-flex items-center border border-[var(--border)] bg-[var(--bg)]/92 backdrop-blur-sm transition-all duration-200 ease-out ${
          chromeVisible
            ? "translate-y-0 opacity-100"
            : "-translate-y-20 opacity-0 pointer-events-none"
        }`}
      >
        <span
          className="hidden sm:inline px-2.5 py-1.5 text-[11px] font-semibold border-r border-[var(--border)] max-w-[180px] truncate"
          title={`${artifact.title} — Navuln Atelier v${ATELIER_VERSION}`}
        >
          {artifact.title}
        </span>
        <button
          type="button"
          onClick={() => setShowSource((v) => !v)}
          className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer inline-flex items-center gap-1 mono text-[11px]"
          title={showSource ? "Show rendered" : "View source"}
          aria-label={showSource ? "Show rendered" : "View source"}
        >
          {showSource ? <Eye size={12} /> : <Code2 size={12} />}
        </button>
        <a
          href={exportHref}
          className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] inline-flex items-center"
          title="Download standalone HTML"
          aria-label="Download standalone HTML"
        >
          <Download size={12} />
        </a>
        <button
          type="button"
          onClick={onToggleTheme}
          className="px-2 py-1.5 border-r border-[var(--border)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          title="Toggle theme"
          aria-label="Toggle theme"
        >
          {theme === "dark" ? <Sun size={12} /> : <Moon size={12} />}
        </button>
        <button
          type="button"
          onClick={toggleFullscreen}
          className="px-2 py-1.5 hover:bg-[var(--bg-subtle)] cursor-pointer"
          title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
        >
          {isFullscreen ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
        </button>
      </div>

      <div className="flex-1 min-h-0 w-full h-full overflow-hidden">
        {showSource ? (
          <div className="w-full h-full flex flex-col overflow-hidden">
            <div className="h-10 border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between px-3 pr-36 gap-2 shrink-0 overflow-x-auto">
              <div className="flex items-center gap-1">
                {filePaths.map((fp) => (
                  <button
                    key={fp}
                    type="button"
                    onClick={() => setActiveSourceFile(fp)}
                    className={`px-2.5 py-1 mono text-[11px] border cursor-pointer ${
                      fp === sourceFile
                        ? "border-[var(--fg)] bg-[var(--bg)] text-[var(--fg)]"
                        : "border-transparent text-[var(--fg-muted)]"
                    }`}
                  >
                    {fp}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyText(selectedSource);
                  if (ok) {
                    setCopiedSource(true);
                    setTimeout(() => setCopiedSource(false), 1600);
                  }
                }}
                className="sp-btn sp-btn-ghost !py-1 !px-2 shrink-0"
              >
                {copiedSource ? <Check size={11} /> : <Copy size={11} />}
                Copy
              </button>
            </div>
            <pre className="flex-1 overflow-auto p-5 m-0 mono text-xs leading-relaxed whitespace-pre-wrap">
              {selectedSource}
            </pre>
          </div>
        ) : (
          <React.Suspense fallback={null}>
          {isMarkdown ? (
          <MarkdownView
            content={entryContent}
            theme={theme}
            annotateMode={false}
            annotations={[]}
            onScrollTop={reportScroll}
            resolveUrl={resolveUrl}
            publicMode
          />
        ) : isMarkdownDeck ? (
          <DeckView
            markdown={entryContent}
            theme={theme}
            annotateMode={false}
            annotations={[]}
            slideIndex={slideIndex}
            onSlideChange={setSlideIndex}
            resolveUrl={resolveUrl}
          />
        ) : isDiagram ? (
          <DiagramView
            kind={artifact.kind as "mermaid" | "svg"}
            content={entryContent}
            slug={artifact.slug}
            theme={theme}
            annotateMode={false}
            annotations={[]}
          />
        ) : (
          <SandboxView
            artifactIdOrSlug={artifact.slug}
            version={version}
            theme={theme}
            publicMode
            onScrollTop={reportScroll}
          />
        )}
          </React.Suspense>
        )}
      </div>
    </div>
  );
};
