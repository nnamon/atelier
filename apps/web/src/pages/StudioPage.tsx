import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AnnotationAnchor,
  AnnotationThread,
  ArtifactDetail,
  KvEntry,
  PresenceActor,
  TreeDiff,
  Visibility,
} from "@atelier/shared";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Code2,
  Copy,
  Eye,
  Globe,
  Lock,
  MessageSquare,
  Moon,
  MousePointer2,
  Pencil,
  Pin,
  Share2,
  Sun,
  X,
} from "lucide-react";
import { api } from "../lib/api.js";
import { actorInitials, shortActorLabel } from "../lib/actor.js";
import { copyText } from "../lib/clipboard.js";
import { useCollabRoom } from "../lib/useCollab.js";
import { useScrollChrome } from "../lib/useScrollChrome.js";
import type { ReadingAnchor } from "../lib/readingAnchor.js";
import { MarkdownView } from "../components/MarkdownView.js";
import { DeckView } from "../components/DeckView.js";
import { DiagramView, type DiagramHandle } from "../components/DiagramView.js";
import { SandboxView, type SandboxHandle } from "../components/SandboxView.js";
import { InspectorPanel, type InspectorTab } from "../components/InspectorPanel.js";
import { RevisionDiffView } from "../components/RevisionDiffView.js";

const CollabEditor = React.lazy(() =>
  import("../components/CollabEditor.js").then((m) => ({ default: m.CollabEditor }))
);
const ObsidianMarkdownEditor = React.lazy(() =>
  import("../components/ObsidianMarkdownEditor.js").then((m) => ({
    default: m.ObsidianMarkdownEditor,
  }))
);

interface StudioPageProps {
  idOrSlug: string;
  embedMode: boolean;
  theme: "light" | "dark";
  appVersion: string;
  onToggleTheme: () => void;
  onBack: () => void;
}

type ViewMode = "preview" | "split" | "source";

function useViewportWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return w;
}

export const StudioPage: React.FC<StudioPageProps> = ({
  idOrSlug,
  embedMode,
  theme,
  appVersion,
  onToggleTheme,
  onBack,
}) => {
  const viewportWidth = useViewportWidth();
  // Spec breakpoints: Phone < 520px (never in ?embed=1), Side-Browser / Compact < 1024px or ?embed=1
  const isPhone = !embedMode && viewportWidth < 520;
  const isCompactEmbed = embedMode && viewportWidth < 560;
  const isDesktop = !embedMode && viewportWidth >= 1024;
  const canSplit = viewportWidth >= 680;

  const [artifact, setArtifact] = useState<ArtifactDetail | null>(null);
  const [liveFiles, setLiveFiles] = useState<Record<string, string>>({});
  const [annotations, setAnnotations] = useState<AnnotationThread[]>([]);
  const [diff, setDiff] = useState<{ fromVersion: number; toVersion: number; diff: TreeDiff } | null>(
    null
  );
  const [kv, setKv] = useState<KvEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>("preview");
  const [markdownEditMode, setMarkdownEditMode] = useState(false);
  const [activeFile, setActiveFile] = useState<string>("");
  const [viewingVersion, setViewingVersion] = useState<number | undefined>(undefined);
  const [diffRange, setDiffRange] = useState<{ from: number; to: number } | null>(null);
  const [customDiff, setCustomDiff] = useState<{
    fromVersion: number;
    toVersion: number;
    diff: TreeDiff;
  } | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [slideIndex, setSlideIndex] = useState(0);

  const [annotateMode, setAnnotateMode] = useState(false);
  const [pendingAnchor, setPendingAnchor] = useState<AnnotationAnchor | null>(null);
  const [quickPinBody, setQuickPinBody] = useState("");
  const [quickPinBusy, setQuickPinBusy] = useState(false);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);

  const [railOpen, setRailOpen] = useState<boolean>(!embedMode && window.innerWidth >= 1024);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("comments");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareSlugDraft, setShareSlugDraft] = useState("");
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  const [followingActorId, setFollowingActorId] = useState<string | null>(null);
  const [jumpToLine, setJumpToLine] = useState<{ line: number; nonce: number } | null>(null);
  const [readingAnchor, setReadingAnchor] = useState<ReadingAnchor | null>(null);
  const [showPointers, setShowPointers] = useState(true);
  const [presenceOpen, setPresenceOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  const sandboxRef = useRef<SandboxHandle>(null);
  const diagramRef = useRef<DiagramHandle>(null);
  const collabConnectedRef = useRef(false);
  const anchorCaptureFnRef = useRef<(() => Omit<ReadingAnchor, "nonce"> | null) | null>(null);
  const anchorNonceRef = useRef(0);

  const registerAnchorCapture = useCallback(
    (fn: (() => Omit<ReadingAnchor, "nonce"> | null) | null) => {
      anchorCaptureFnRef.current = fn;
    },
    []
  );

  const captureReadingAnchor = useCallback(() => {
    const snap = anchorCaptureFnRef.current?.();
    if (!snap) return;
    anchorNonceRef.current += 1;
    setReadingAnchor({ ...snap, nonce: anchorNonceRef.current });
  }, []);

  const switchViewMode = useCallback(
    (next: ViewMode | ((prev: ViewMode) => ViewMode)) => {
      captureReadingAnchor();
      setDiffRange(null);
      setViewMode(next);
    },
    [captureReadingAnchor]
  );

  const toggleMarkdownEditMode = useCallback(
    (next?: boolean) => {
      captureReadingAnchor();
      setDiffRange(null);
      setMarkdownEditMode((prev) => (next !== undefined ? next : !prev));
    },
    [captureReadingAnchor]
  );

  // Reset transient state cleanly when switching between artifacts
  useEffect(() => {
    setViewingVersion(undefined);
    setDiffRange(null);
    setCustomDiff(null);
    setDiffError(null);
    setMarkdownEditMode(false);
    setReadingAnchor(null);
    setSlideIndex(0);
    setAnnotateMode(false);
    setPendingAnchor(null);
    setActiveAnnotationId(null);
    setFollowingActorId(null);
    setJumpToLine(null);
    setPresenceOpen(false);
    setShareOpen(false);
  }, [idOrSlug]);

  const fetchBundle = useCallback(
    async (versionOverride?: number, preserveLiveFiles = false) => {
      try {
        const res = await api.getArtifact(idOrSlug, versionOverride);
        setArtifact(res.artifact);
        setShareSlugDraft(res.artifact.slug);
        if (!preserveLiveFiles || versionOverride !== undefined) {
          setLiveFiles(res.artifact.files);
        }
        setAnnotations(res.annotations);
        setDiff(res.diff);
        setKv(res.kv);
        setActiveFile((prev) =>
          prev && res.artifact.files[prev] !== undefined ? prev : res.artifact.entryFile
        );
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load artifact");
      } finally {
        setLoading(false);
      }
    },
    [idOrSlug]
  );

  useEffect(() => {
    setLoading(true);
    fetchBundle(viewingVersion, false);
  }, [fetchBundle, viewingVersion]);

  // Fetch exact revision diff whenever user opens or changes the Quip Redline Diff range
  useEffect(() => {
    if (!diffRange || !artifact) {
      setCustomDiff(null);
      setDiffError(null);
      setDiffLoading(false);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    setDiffError(null);
    api
      .getDiff(artifact.id, diffRange.from, diffRange.to)
      .then((res) => {
        if (!cancelled) {
          setCustomDiff(res);
          setDiffLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDiffError(err instanceof Error ? err.message : "Failed to load diff");
          setDiffLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [diffRange, artifact?.id]);

  // Keep document.title informative
  useEffect(() => {
    if (artifact?.title) {
      document.title = `${artifact.title} — Navuln Atelier`;
    }
    return () => {
      document.title = "Navuln Atelier";
    };
  }, [artifact?.title]);

  const collab = useCollabRoom({
    artifactId: artifact?.id ?? null,
    enabled: Boolean(artifact && viewingVersion === undefined),
    onFilesChange: useCallback((nextFiles: Record<string, string>) => {
      if (Object.keys(nextFiles).length > 0) {
        setLiveFiles(nextFiles);
      }
    }, []),
    onArtifactEvent: useCallback(
      (ev) => {
        // Never overwrite live Yjs editor files when non-file events or checkpoints arrive
        const preserveLive = collabConnectedRef.current && ev !== "revision_created";
        fetchBundle(viewingVersion, preserveLive);
      },
      [fetchBundle, viewingVersion]
    ),
    onServerSync: useCallback(
      (latestVersion: number) => {
        // Always refresh metadata (latestVersion badge, revisions, annotations, diff) on reconnect/resume!
        // Keep Yjs as the live file authority while preserving latest server files when disconnected.
        if (viewingVersion === undefined) {
          fetchBundle(undefined, latestVersion > 0 && collabConnectedRef.current);
        }
      },
      [fetchBundle, viewingVersion]
    ),
  });
  collabConnectedRef.current = collab.connected;

  // Broadcast own view/file/slide awareness (merged cleanly inside useCollab)
  useEffect(() => {
    collab.sendPresence({
      activeView: viewMode === "preview" ? "canvas" : viewMode === "split" ? "split" : "code",
      activeFile: activeFile || artifact?.entryFile,
      slideIndex: artifact?.kind === "deck" ? slideIndex : undefined,
    });
  }, [viewMode, activeFile, slideIndex, artifact?.entryFile, artifact?.kind, collab.sendPresence]);

  // Remote collaborators (excludes self so we only render OTHER people's cursors/lines)
  const remotePresence = useMemo(
    () =>
      collab.presence.filter((p) =>
        collab.selfActorId ? p.actorId !== collab.selfActorId : true
      ),
    [collab.presence, collab.selfActorId]
  );

  // Follow mode: mirror target's view, file, slide, and scroll line; auto-clear if target disconnects
  const followedActor = useMemo(
    () => (followingActorId ? remotePresence.find((p) => p.actorId === followingActorId) ?? null : null),
    [followingActorId, remotePresence]
  );

  useEffect(() => {
    if (!followingActorId) return;
    if (!followedActor) {
      setFollowingActorId(null);
      return;
    }
    if (followedActor.activeFile && liveFiles[followedActor.activeFile] !== undefined) {
      setActiveFile(followedActor.activeFile);
    }
    if (followedActor.slideIndex !== undefined) {
      setSlideIndex(followedActor.slideIndex);
    }
    if (followedActor.activeLine !== undefined) {
      setJumpToLine((prev) => ({
        line: followedActor.activeLine!,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    }
    if (followedActor.activeView === "code") {
      setViewMode("source");
    } else if (followedActor.activeView === "split" && canSplit) {
      setViewMode("split");
    } else if (followedActor.activeView === "canvas" || followedActor.activeView === "preview") {
      setViewMode("preview");
    }
  }, [followingActorId, followedActor, liveFiles, canSplit]);

  // Auto-fallback Split -> Preview if viewport shrinks below split threshold
  useEffect(() => {
    if (viewMode === "split" && !canSplit) {
      setViewMode("preview");
    }
  }, [canSplit, viewMode]);

  const handleSaveCheckpoint = useCallback(async () => {
    if (!artifact) return;
    setSaving(true);
    try {
      const res = await api.checkpoint(artifact.id, "Manual save");
      await fetchBundle(undefined, true);
      setSaveToast(res.saved ? `Saved v${res.artifact.latestVersion}` : "No unsaved changes");
      setTimeout(() => setSaveToast(null), 2000);
    } finally {
      setSaving(false);
    }
  }, [artifact, fetchBundle]);

  // Global keyboard shortcuts (Desktop ergonomics)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSaveCheckpoint();
        return;
      }
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Escape") {
        setAnnotateMode(false);
        setPendingAnchor(null);
        setQuickPinBody("");
        setShareOpen(false);
        setPresenceOpen(false);
      } else if (e.key.toLowerCase() === "a") {
        if (viewMode === "source") setViewMode("preview");
        setAnnotateMode((v) => !v);
      } else if (e.key.toLowerCase() === "r") {
        setRailOpen((v) => !v);
      } else if (e.key.toLowerCase() === "c") {
        switchViewMode((m) => (m === "source" ? "preview" : "source"));
      } else if (e.key.toLowerCase() === "e" && artifact?.kind === "markdown" && viewingVersion === undefined) {
        captureReadingAnchor();
        setViewMode("preview");
        setMarkdownEditMode((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSaveCheckpoint, viewMode, artifact?.kind, viewingVersion, switchViewMode, captureReadingAnchor]);

  const filePaths = useMemo(() => {
    const keys = Object.keys(liveFiles);
    if (keys.length === 0 && artifact) return Object.keys(artifact.files);
    return keys.sort();
  }, [liveFiles, artifact]);

  // Ensure activeFile stays valid if a collaborator deletes the currently selected file
  useEffect(() => {
    if (filePaths.length > 0 && !filePaths.includes(activeFile)) {
      setActiveFile(filePaths[0]!);
    }
  }, [filePaths, activeFile]);

  // Single canonical 1-based pin numbering shared between canvas markers and Comments panel
  const pinNumbers = useMemo(() => {
    const map = new Map<string, number>();
    let n = 1;
    for (const a of annotations) {
      if (a.status === "open") map.set(a.id, n++);
    }
    return map;
  }, [annotations]);

  const isDirty = useMemo(() => {
    if (!artifact || viewingVersion !== undefined) return false;
    const saved = artifact.files;
    const liveKeys = Object.keys(liveFiles);
    if (liveKeys.length === 0) return false;
    if (liveKeys.length !== Object.keys(saved).length) return true;
    return liveKeys.some((k) => liveFiles[k] !== saved[k]);
  }, [artifact, liveFiles, viewingVersion]);

  const currentEntryContent = useMemo(() => {
    if (!artifact) return "";
    return liveFiles[artifact.entryFile] ?? artifact.files[artifact.entryFile] ?? "";
  }, [artifact, liveFiles]);

  const isMarkdown = artifact?.kind === "markdown";
  const isMarkdownDeck =
    artifact?.kind === "deck" && !/\.(tsx|ts|jsx|js)$/i.test(artifact.entryFile);
  const isDiagram = artifact?.kind === "mermaid" || artifact?.kind === "svg";

  const handlePickAnchor = useCallback(
    (anchor: AnnotationAnchor) => {
      setPendingAnchor(anchor);
      setQuickPinBody("");
      setAnnotateMode(false);
      // On Desktop, open the side-by-side docked Inspector rail (doesn't cover content);
      // on Phone / Side-Browser / Tablet, use the compact non-blocking Quick Pin sheet instead of full-screen drawer!
      if (isDesktop) {
        setInspectorTab("comments");
        setRailOpen(true);
      }
    },
    [isDesktop]
  );

  const handleSubmitQuickPin = useCallback(async () => {
    if (!artifact || !pendingAnchor || !quickPinBody.trim() || quickPinBusy) return;
    setQuickPinBusy(true);
    try {
      const res = await api.createAnnotation(artifact.id, {
        anchor: pendingAnchor,
        body: quickPinBody.trim(),
        authorLabel: collab.localActorLabel,
      });
      setQuickPinBody("");
      setPendingAnchor(null);
      await fetchBundle(viewingVersion, true);
      const watchers = res.notifiedWatchers ?? 0;
      setSaveToast(
        watchers > 0
          ? `Pinned · notified ${watchers} agent${watchers === 1 ? "" : "s"}`
          : "Pinned comment"
      );
      setTimeout(() => setSaveToast(null), 2200);
    } catch (err) {
      setSaveToast(err instanceof Error ? err.message : "Failed to post pin");
      setTimeout(() => setSaveToast(null), 2800);
    } finally {
      setQuickPinBusy(false);
    }
  }, [artifact, pendingAnchor, quickPinBody, quickPinBusy, collab.localActorLabel, fetchBundle, viewingVersion]);

  const handleFocusAnnotation = useCallback((ann: AnnotationThread) => {
    setActiveAnnotationId(ann.id);
    setFocusNonce((n) => n + 1);
    setViewMode((m) => (m === "source" ? "preview" : m));
    if (ann.anchor.slideIndex !== undefined) {
      setSlideIndex(ann.anchor.slideIndex);
    }
    sandboxRef.current?.highlightAnchor(ann.anchor);
  }, []);

  const handleCapturePng = async () => {
    if (!artifact) return;
    let dataUrl: string;
    if (isDiagram && diagramRef.current) {
      dataUrl = await diagramRef.current.capturePng();
    } else if (sandboxRef.current) {
      dataUrl = await sandboxRef.current.capturePng();
    } else {
      throw new Error("PNG capture is available for Canvas, 3D, SVG, and Mermaid artifacts");
    }
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `${artifact.slug}-v${artifact.latestVersion}.png`;
    a.click();
  };

  const handleUpdateShare = async (vis: Visibility, slugOverride?: string) => {
    if (!artifact) return;
    setShareError(null);
    try {
      const res = await api.setShare(artifact.id, vis, slugOverride);
      await fetchBundle(viewingVersion, true);
      if (slugOverride && res.artifact.slug !== idOrSlug) {
        const suffix = embedMode ? "?embed=1" : "";
        window.history.replaceState({}, "", `/a/${encodeURIComponent(res.artifact.slug)}${suffix}`);
      }
    } catch (err) {
      setShareError(err instanceof Error ? err.message : "Failed to update sharing");
    }
  };

  const isHistorical = viewingVersion !== undefined;

  const showQuickPinSheet = Boolean(pendingAnchor && !isDesktop && !railOpen);
  const isObsidianReader = Boolean(isMarkdown && viewMode === "preview");
  const isScrollableSandbox = Boolean(
    (artifact?.kind === "html" || artifact?.kind === "react") && viewMode === "preview"
  );

  // Use zero-reflow GPU transform overlays for ALL auto-hiding chrome (Obsidian Markdown + scrollable HTML/React).
  // Views where chrome stays docked (Raw Code, Split, Deck, Diagram, 3D, Desktop rail open, Annotate) pin chrome
  // statically in-flow so showing/hiding UI elements NEVER resizes the viewport or shifts reading position!
  const floatingChrome =
    (isObsidianReader || isScrollableSandbox) &&
    !followedActor &&
    !isHistorical &&
    !diffRange &&
    !annotateMode &&
    !(railOpen && isDesktop);

  // Auto-hide overlay top & bottom bars when scrolling down to read distraction-free
  // MUST be called unconditionally before any early returns (Rules of Hooks!)
  const { chromeVisible, reportScroll } = useScrollChrome({
    pinned:
      !floatingChrome ||
      annotateMode ||
      railOpen ||
      showQuickPinSheet ||
      shareOpen ||
      presenceOpen ||
      isHistorical ||
      Boolean(followedActor),
    resetKey: `${idOrSlug}:${viewMode}`,
  });

  if (loading && !artifact) {
    return (
      <div className="w-full h-full flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
        Loading studio…
      </div>
    );
  }

  if (error || !artifact) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-6">
        <div className="mono text-xs text-[var(--danger)]">{error ?? "Artifact not found"}</div>
        <button type="button" onClick={onBack} className="sp-btn sp-btn-ghost">
          ← Back to Library
        </button>
      </div>
    );
  }

  const openCommentCount = annotations.filter((a) => a.status === "open").length;
  const shareUrl = `${location.origin}/s/${artifact.slug}`;
  const showEditor = viewMode === "source" || viewMode === "split";
  const showStage = viewMode === "preview" || viewMode === "split";

  const renderPrimaryStage = () => {
    if (isMarkdown) {
      // Rendered mode defaults to Obsidian Reading View (native DOM -> 0px scroll jumps on long docs!),
      // with one-tap Live Preview Edit mode (ObsidianMarkdownEditor) when markdownEditMode is active.
      if (viewMode === "preview" && markdownEditMode && !isHistorical) {
        return (
          <React.Suspense
            fallback={
              <div className="w-full h-full flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
                Loading live editor…
              </div>
            }
          >
            <ObsidianMarkdownEditor
              ytext={collab.getYText(artifact.entryFile)}
              readOnlyContent={isHistorical ? currentEntryContent : undefined}
              activeFile={artifact.entryFile}
              synced={collab.synced}
              awareness={collab.awareness}
              theme={theme}
              annotateMode={annotateMode}
              annotations={annotations}
              pinNumbers={pinNumbers}
              activeAnnotationId={activeAnnotationId}
              focusNonce={focusNonce}
              remotePresence={remotePresence}
              jumpToLine={jumpToLine}
              initialAnchor={readingAnchor}
              onRegisterAnchorCapture={registerAnchorCapture}
              onLocationChange={({ line, section }) =>
                collab.sendPresence({
                  activeLine: line,
                  activeSection: section,
                  status: section ? `L${line} · ${section}` : `Line ${line}`,
                })
              }
              onSaveCheckpoint={handleSaveCheckpoint}
              onPickAnchor={handlePickAnchor}
              onSelectAnnotation={(id) => {
                setActiveAnnotationId(id);
                setFocusNonce((n) => n + 1);
                setInspectorTab("comments");
                setRailOpen(true);
              }}
              onScrollTop={reportScroll}
              floatingHeader={floatingChrome}
            />
          </React.Suspense>
        );
      }
      return (
        <MarkdownView
          content={currentEntryContent}
          theme={theme}
          annotateMode={annotateMode}
          annotations={annotations}
          presence={collab.presence}
          remotePresence={remotePresence}
          activeFile={artifact.entryFile}
          pinNumbers={pinNumbers}
          activeAnnotationId={activeAnnotationId}
          focusNonce={focusNonce}
          jumpToLine={jumpToLine}
          initialAnchor={readingAnchor}
          onRegisterAnchorCapture={viewMode === "preview" ? registerAnchorCapture : undefined}
          floatingHeader={floatingChrome && viewMode === "preview"}
          onPickAnchor={handlePickAnchor}
          onSelectAnnotation={(id) => {
            setActiveAnnotationId(id);
            setFocusNonce((n) => n + 1);
            setInspectorTab("comments");
            setRailOpen(true);
          }}
          onScrollTop={reportScroll}
          onLocationChange={({ line, section }) =>
            collab.sendPresence({
              activeLine: line,
              activeSection: section,
              status: section ? `Reading · ${section}` : "Reading",
            })
          }
        />
      );
    }
    if (isMarkdownDeck) {
      return (
        <DeckView
          markdown={currentEntryContent}
          theme={theme}
          annotateMode={annotateMode}
          annotations={annotations}
          pinNumbers={pinNumbers}
          activeAnnotationId={activeAnnotationId}
          slideIndex={slideIndex}
          onSlideChange={setSlideIndex}
          onPickAnchor={handlePickAnchor}
          onSelectAnnotation={(id) => {
            setActiveAnnotationId(id);
            setInspectorTab("comments");
            setRailOpen(true);
          }}
        />
      );
    }
    if (isDiagram) {
      return (
        <DiagramView
          ref={diagramRef}
          kind={artifact.kind as "mermaid" | "svg"}
          content={currentEntryContent}
          slug={artifact.slug}
          theme={theme}
          annotateMode={annotateMode}
          annotations={annotations}
          pinNumbers={pinNumbers}
          activeAnnotationId={activeAnnotationId}
          onPickAnchor={handlePickAnchor}
          onSelectAnnotation={(id) => {
            setActiveAnnotationId(id);
            setInspectorTab("comments");
            setRailOpen(true);
          }}
        />
      );
    }
    return (
      <SandboxView
        ref={sandboxRef}
        artifactIdOrSlug={artifact.id}
        files={liveFiles}
        version={viewingVersion}
        theme={theme}
        annotateMode={annotateMode}
        showPointers={showPointers}
        annotations={annotations}
        pinNumbers={pinNumbers}
        activeAnnotationId={activeAnnotationId}
        remotePresence={remotePresence}
        onPickAnchor={handlePickAnchor}
        onSelectAnnotation={(id) => {
          setActiveAnnotationId(id);
          setInspectorTab("comments");
          setRailOpen(true);
        }}
        onPointerMove={(pointerPct) => collab.sendPresence({ pointerPct })}
        onScrollTop={reportScroll}
        topInsetPx={floatingChrome && isScrollableSandbox ? 40 : 0}
        onKvMutated={() => fetchBundle(viewingVersion, true)}
      />
    );
  };

  return (
    <div className="relative w-full h-full flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden pt-safe">
      {/* Top Swiss Pure Hairline Bar — pure GPU overlay slide when auto-hiding (0px layout shift), static in-flow when pinned */}
      <header
        style={floatingChrome ? { top: "env(safe-area-inset-top, 0px)" } : undefined}
        className={`${
          floatingChrome
            ? `absolute left-0 right-0 z-20 transition-[transform,opacity] duration-200 ease-out will-change-transform ${
                chromeVisible
                  ? "translate-y-0 opacity-100"
                  : "-translate-y-full opacity-0 pointer-events-none"
              }`
            : "relative shrink-0"
        } ${
          isPhone ? "h-10 px-2" : isCompactEmbed ? "h-[38px] px-1.5 gap-1" : embedMode ? "h-[38px] px-2.5 gap-2" : "h-10 px-3 gap-2"
        } border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-sm flex items-center justify-between`}
      >
        {/* Left: Back + Brand Mark + Title + Version */}
        <div className="flex items-center gap-1 min-w-0 flex-1">
          <button
            type="button"
            onClick={onBack}
            className={`${
              isPhone ? "min-w-[40px] min-h-[40px]" : "p-1"
            } flex items-center justify-center text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer shrink-0`}
            title="All artifacts"
            aria-label="Back to library"
          >
            <ArrowLeft size={14} />
          </button>

          {!isPhone && !isCompactEmbed && (
            <div className="w-5 h-5 rounded-[2px] bg-[var(--accent)] text-[var(--accent-fg)] grid place-items-center shrink-0">
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                <path
                  d="M2.5 13.5L8 2.5L13.5 13.5M4.8 9.5H11.2"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          )}

          <div className="min-w-0 flex items-center gap-1.5">
            {isDesktop && (
              <>
                <span
                  className="text-[12.5px] font-semibold tracking-tight shrink-0"
                  title={`Navuln Atelier v${appVersion}`}
                >
                  Atelier
                </span>
                <span
                  data-testid="atelier-version"
                  className="mono text-[10px] text-[var(--fg-muted)] shrink-0"
                  title={`Navuln Atelier v${appVersion}`}
                >
                  v{appVersion}
                </span>
                <span className="text-[var(--fg-muted)] shrink-0">/</span>
              </>
            )}
            <span className="text-[12.5px] font-medium truncate">{artifact.title}</span>
            {!isCompactEmbed && (
              <button
                type="button"
                onClick={() => {
                  setInspectorTab("history");
                  setRailOpen(true);
                }}
                className="mono text-[10px] px-1.5 py-0.5 border border-[var(--border)] text-[var(--fg-muted)] hover:text-[var(--fg)] shrink-0 cursor-pointer"
                title="Revision history"
              >
                v{viewingVersion ?? artifact.latestVersion}
              </button>
            )}
            {/* Compact Live Connection Indicator (always visible on all 3 form factors) */}
            <span
              title={
                isHistorical
                  ? "Historical read-only view"
                  : collab.connected
                    ? `Live synced (${collab.presence.length} online)`
                    : "Reconnecting…"
              }
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isHistorical
                  ? "bg-[var(--fg-muted)]"
                  : collab.connected
                    ? "bg-[var(--live)]"
                    : "bg-[var(--warn)]"
              }`}
            />
            {/* One-tap Save Checkpoint pill when editing directly in Obsidian Rendered mode */}
            {isDirty && !showEditor && !isHistorical && (
              <button
                type="button"
                onClick={handleSaveCheckpoint}
                disabled={saving}
                className="mono text-[10px] px-1.5 py-0.5 border border-[var(--fg)] bg-[var(--fg)] text-[var(--bg)] rounded-[2px] shrink-0 cursor-pointer"
                title="Save revision checkpoint (⌘S)"
              >
                {saving ? "…" : "Save"}
              </button>
            )}
          </div>
        </div>

        {/* Center: Explicit Render / Split / Raw toggle (visible on Desktop & T3 Side-Browser!) */}
        {!isPhone && (
          <div className="flex items-center shrink-0">
            <div className="sp-seg">
              <button
                type="button"
                data-active={viewMode === "preview"}
                onClick={() => switchViewMode("preview")}
                className={isCompactEmbed ? "!px-1.5 !text-[10px]" : undefined}
              >
                {isCompactEmbed ? (isMarkdown ? "Read" : "View") : isMarkdown ? "Rendered" : "Canvas"}
              </button>
              {canSplit && (
                <button
                  type="button"
                  data-active={viewMode === "split"}
                  onClick={() => switchViewMode("split")}
                >
                  Split
                </button>
              )}
              <button
                type="button"
                data-active={viewMode === "source"}
                onClick={() => switchViewMode("source")}
                className={isCompactEmbed ? "!px-1.5 !text-[10px]" : undefined}
              >
                {isMarkdown ? "Raw" : "Code"}
              </button>
            </div>
          </div>
        )}

        {/* Right: Presence + Annotate + Comments + Theme + Share */}
        <div className={`flex items-center ${isCompactEmbed ? "gap-1" : "gap-1.5"} shrink-0`}>
          {saveToast && (
            <span className="hidden md:inline mono text-[10px] text-[var(--live)]">
              {saveToast}
            </span>
          )}

          {/* Google Docs-style Live Presence Avatar Stack (visible on Desktop, Side-Browser, AND Phone!) */}
          <div className="flex items-center gap-1 pr-1 border-r border-[var(--border)]">
            <button
              type="button"
              onClick={() => {
                setNameDraft(collab.localActorLabel);
                setPresenceOpen((v) => !v);
              }}
              title="Collaborators online — click to jump, follow, or rename yourself"
              className="flex items-center -space-x-1.5 cursor-pointer py-0.5 px-1 rounded-[2px] hover:bg-[var(--bg-subtle)]"
            >
              {(collab.presence.length > 0
                ? collab.presence.slice(0, isPhone ? 3 : 5)
                : [
                    {
                      actorId: "self",
                      actorType: "human" as const,
                      label: collab.localActorLabel,
                      color: collab.localColor,
                      activeView: "canvas" as const,
                      updatedAt: Date.now(),
                    },
                  ]
              ).map((actor: PresenceActor) => {
                const isFollowing = followingActorId === actor.actorId;
                const bg = actor.actorType === "agent" ? "var(--live)" : actor.color;
                return (
                  <span
                    key={actor.actorId}
                    style={{ backgroundColor: bg }}
                    className={`${
                      isPhone ? "w-5 h-5 text-[8.5px]" : "w-6 h-6 text-[9.5px]"
                    } rounded-full text-white mono font-bold inline-flex items-center justify-center ring-2 ${
                      isFollowing ? "ring-[var(--live)] scale-110" : "ring-[var(--bg)]"
                    }`}
                  >
                    {actorInitials(actor.label, actor.actorType)}
                  </span>
                );
              })}
              {collab.presence.length > (isPhone ? 3 : 5) && (
                <span className="w-5 h-5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border)] text-[var(--fg)] mono text-[8.5px] font-bold inline-flex items-center justify-center ring-2 ring-[var(--bg)]">
                  +{collab.presence.length - (isPhone ? 3 : 5)}
                </span>
              )}
            </button>

            {!isPhone && !isMarkdown && !isMarkdownDeck && !isDiagram && (
              <button
                type="button"
                onClick={() => setShowPointers((v) => !v)}
                className={`h-6 w-6 border rounded-[2px] flex items-center justify-center cursor-pointer ${
                  showPointers
                    ? "border-[var(--border)] text-[var(--fg)]"
                    : "border-[var(--border)] text-[var(--fg-muted)] opacity-50"
                }`}
                title={showPointers ? "Hide remote pointers" : "Show remote pointers"}
              >
                <MousePointer2 size={11} />
              </button>
            )}
          </div>

          {/* Quick Render/Raw toggle in phone top bar */}
          {isPhone && (
            <button
              type="button"
              onClick={() => switchViewMode((m) => (m === "source" ? "preview" : "source"))}
              className="sp-btn sp-btn-ghost min-h-[36px] min-w-[36px] !px-2"
              title={isMarkdown ? "Toggle Rendered / Raw" : "Toggle Canvas / Code"}
            >
              {viewMode === "source" ? <Eye size={14} /> : <Code2 size={14} />}
            </button>
          )}

          {/* Desktop & T3 Side-Browser actions */}
          {!isPhone && (
            <>
              {isMarkdown && !isHistorical && viewMode === "preview" && (
                <button
                  type="button"
                  data-active={markdownEditMode}
                  onClick={() => toggleMarkdownEditMode()}
                  className={`sp-btn sp-btn-ghost ${isCompactEmbed ? "!px-1.5 !py-1.5" : "!py-1.5"}`}
                  title={
                    markdownEditMode
                      ? "Switch back to Reading View (E)"
                      : "Edit directly in Obsidian Live Preview (E)"
                  }
                >
                  {markdownEditMode ? <BookOpen size={12} /> : <Pencil size={12} />}
                  {isDesktop && <span>{markdownEditMode ? "Reading" : "Edit"}</span>}
                </button>
              )}

              <button
                type="button"
                data-active={annotateMode}
                onClick={() => {
                  if (viewMode === "source") switchViewMode("preview");
                  setAnnotateMode((v) => !v);
                }}
                className={`sp-btn sp-btn-ghost ${isCompactEmbed ? "!px-1.5 !py-1.5" : "!py-1.5"}`}
                title="Annotate any element or text (A)"
              >
                <Pin size={12} />
                {isDesktop && <span>Annotate</span>}
              </button>

              <button
                type="button"
                data-active={railOpen}
                onClick={() => setRailOpen((v) => !v)}
                className={`sp-btn sp-btn-ghost ${isCompactEmbed ? "!px-1.5 !py-1.5" : "!py-1.5"}`}
                title="Toggle Comments & Inspector (R)"
              >
                <MessageSquare size={12} />
                {isDesktop && <span>Comments</span>}
                {openCommentCount > 0 && (
                  <span className="mono text-[10px]">({openCommentCount})</span>
                )}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            className={`sp-btn sp-btn-ghost ${
              isPhone ? "min-h-[36px] min-w-[36px] !px-2" : isCompactEmbed ? "!px-1.5 !py-1.5" : "!px-2 !py-1.5"
            }`}
            title="Toggle Light / Dark"
          >
            {theme === "dark" ? <Sun size={13} /> : <Moon size={13} />}
          </button>

          {!isPhone && (
            <button
              type="button"
              onClick={() => setShareOpen(true)}
              className={`sp-btn sp-btn-solid ${isCompactEmbed ? "!px-1.5 !py-1.5" : "!py-1.5"}`}
              title="Share artifact"
              aria-label="Share"
            >
              {isCompactEmbed ? <Share2 size={12} /> : "Share"}
            </button>
          )}
        </div>
      </header>

      {/* Follow Mode Banner */}
      {followedActor && (
        <div className="px-3 py-1 border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between text-[11px] shrink-0">
          <span className="inline-flex items-center gap-1.5 mono">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--live)]" />
            Following <strong>{followedActor.label}</strong>
            {followedActor.status ? ` · ${followedActor.status}` : ""}
          </span>
          <button
            type="button"
            onClick={() => setFollowingActorId(null)}
            className="sp-btn sp-btn-ghost !py-0.5 !px-2 !text-[10px]"
          >
            Stop
          </button>
        </div>
      )}

      {/* Historical Version Banner */}
      {isHistorical && !diffRange && (
        <div className="px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2 text-[11px] shrink-0">
          <span className="mono truncate">
            Viewing snapshot <strong>v{viewingVersion}</strong> (read-only)
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const from = Math.max(0, viewingVersion - 1);
                setDiffRange({ from, to: viewingVersion });
              }}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[10.5px]"
            >
              Show changes
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.restoreRevision(artifact.id, viewingVersion);
                setViewingVersion(undefined);
                await fetchBundle(undefined, false);
              }}
              className="sp-btn sp-btn-solid !py-1 !px-2 !text-[10.5px]"
            >
              Restore v{viewingVersion}
            </button>
            <button
              type="button"
              onClick={() => setViewingVersion(undefined)}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[10.5px]"
            >
              Latest
            </button>
          </div>
        </div>
      )}

      {/* Main Edge-to-Edge Workspace (ZERO outer padding; persistent CollabEditor across Split/Source!) */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        <div className="flex-1 min-w-0 h-full flex overflow-hidden">
          {diffRange ? (
            <RevisionDiffView
              artifact={artifact}
              fromVersion={diffRange.from}
              toVersion={diffRange.to}
              diff={customDiff?.diff ?? null}
              loading={diffLoading}
              error={diffError}
              isPhone={isPhone}
              onChangeRange={(from, to) => setDiffRange({ from, to })}
              onViewSnapshot={(v) => {
                setDiffRange(null);
                setViewingVersion(v === artifact.latestVersion ? undefined : v);
              }}
              onRestoreVersion={async (v) => {
                await api.restoreRevision(artifact.id, v);
                setDiffRange(null);
                setViewingVersion(undefined);
                await fetchBundle(undefined, false);
              }}
              onClose={() => setDiffRange(null)}
            />
          ) : (
            <>
              {showEditor && (
                <div
                  className={`h-full min-w-0 overflow-hidden ${
                    viewMode === "split" ? "w-1/2 border-r border-[var(--border)]" : "w-full"
                  }`}
                >
                  <React.Suspense
                    fallback={
                      <div className="w-full h-full flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
                        Loading editor…
                      </div>
                    }
                  >
                    <CollabEditor
                      filePaths={filePaths}
                      activeFile={activeFile || artifact.entryFile}
                      theme={theme}
                      readOnlyContent={
                        isHistorical
                          ? artifact.files[activeFile || artifact.entryFile] ?? ""
                          : undefined
                      }
                      synced={collab.synced}
                      awareness={collab.awareness}
                      onSelectFile={setActiveFile}
                      getYText={collab.getYText}
                      onAddFile={(fp) => collab.addVirtualFile(fp, "")}
                      onDeleteFile={(fp) => collab.deleteVirtualFile(fp)}
                      onSaveCheckpoint={handleSaveCheckpoint}
                      onScrollTop={reportScroll}
                      onLocationChange={({ line }) =>
                        collab.sendPresence({
                          activeLine: line,
                          status: `Editing ${activeFile || artifact.entryFile} · L${line}`,
                        })
                      }
                      jumpToLine={jumpToLine}
                      initialAnchor={readingAnchor}
                      onRegisterAnchorCapture={viewMode === "source" ? registerAnchorCapture : undefined}
                      saving={saving}
                      dirty={isDirty}
                    />
                  </React.Suspense>
                </div>
              )}

              {showStage && (
                <div className={`h-full min-w-0 overflow-hidden ${viewMode === "split" ? "w-1/2" : "w-full"}`}>
                  {renderPrimaryStage()}
                </div>
              )}
            </>
          )}
        </div>

        {/* Desktop Docked Inspector Rail (>= 1024px and not ?embed=1) */}
        {railOpen && isDesktop && (
          <aside className="w-[356px] shrink-0 h-full border-l border-[var(--border)] bg-[var(--bg)]">
            <InspectorPanel
              artifact={artifact}
              annotations={annotations}
              pinNumbers={pinNumbers}
              diff={diffRange && customDiff ? customDiff : diff}
              kv={kv}
              presence={collab.presence}
              localActorLabel={collab.localActorLabel}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              pendingAnchor={pendingAnchor}
              onClearPendingAnchor={() => setPendingAnchor(null)}
              activeAnnotationId={activeAnnotationId}
              onFocusAnnotation={handleFocusAnnotation}
              onRefresh={() => fetchBundle(viewingVersion, true)}
              onRestoreVersion={async (v) => {
                await api.restoreRevision(artifact.id, v);
                setDiffRange(null);
                setViewingVersion(undefined);
                await fetchBundle(undefined, false);
              }}
              onSelectVersion={(v) => {
                setDiffRange(null);
                setViewingVersion(v);
              }}
              onCompareVersions={(from, to) => {
                setDiffRange({ from, to });
              }}
              activeDiffRange={diffRange}
              onCloseDiff={() => setDiffRange(null)}
              viewingVersion={viewingVersion}
              appVersion={appVersion}
              onCapturePng={!isMarkdown && !isMarkdownDeck ? handleCapturePng : undefined}
              onClose={() => setRailOpen(false)}
            />
          </aside>
        )}

        {/* Overlay Drawer for T3 Side-Browser (?embed=1), Tablet, and Phone */}
        {railOpen && !isDesktop && (
          <div
            className="absolute inset-0 z-30 flex justify-end bg-black/30"
            onClick={() => setRailOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:w-[340px] h-full border-l border-[var(--border)] bg-[var(--bg)]"
            >
              <InspectorPanel
                artifact={artifact}
                annotations={annotations}
                pinNumbers={pinNumbers}
                diff={diffRange && customDiff ? customDiff : diff}
                kv={kv}
                presence={collab.presence}
                localActorLabel={collab.localActorLabel}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                pendingAnchor={pendingAnchor}
                onClearPendingAnchor={() => setPendingAnchor(null)}
                activeAnnotationId={activeAnnotationId}
                onFocusAnnotation={(ann) => {
                  handleFocusAnnotation(ann);
                  setRailOpen(false);
                }}
                onRefresh={() => fetchBundle(viewingVersion, true)}
                onRestoreVersion={async (v) => {
                  await api.restoreRevision(artifact.id, v);
                  setDiffRange(null);
                  setViewingVersion(undefined);
                  setRailOpen(false);
                  await fetchBundle(undefined, false);
                }}
                onSelectVersion={(v) => {
                  setDiffRange(null);
                  setViewingVersion(v);
                  setRailOpen(false);
                }}
                onCompareVersions={(from, to) => {
                  setDiffRange({ from, to });
                  setRailOpen(false);
                }}
                activeDiffRange={diffRange}
                onCloseDiff={() => setDiffRange(null)}
                viewingVersion={viewingVersion}
                appVersion={appVersion}
                onCapturePng={!isMarkdown && !isMarkdownDeck ? handleCapturePng : undefined}
                onPinnedCommentPosted={(watchers) => {
                  setRailOpen(false);
                  setSaveToast(
                    watchers > 0
                      ? `Pinned · notified ${watchers} agent${watchers === 1 ? "" : "s"}`
                      : "Pinned comment"
                  );
                  setTimeout(() => setSaveToast(null), 2200);
                }}
                onClose={() => setRailOpen(false)}
              />
            </div>
          </div>
        )}
      </div>

      {/* Non-blocking status toast (visible on phone & side-browser too!) */}
      {saveToast && (
        <div
          style={{ bottom: isPhone ? "calc(env(safe-area-inset-bottom, 0px) + 46px)" : "16px" }}
          className="fixed left-1/2 -translate-x-1/2 z-40 px-3 py-1.5 bg-[var(--fg)] text-[var(--bg)] mono text-[10.5px] rounded-[2px] shadow-md pointer-events-none"
        >
          {saveToast}
        </div>
      )}

      {/* Zero-Friction Compact Quick Pin Composer (Phone / Side-Browser / Tablet) */}
      {showQuickPinSheet && pendingAnchor && (
        <div
          className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--fg)] bg-[var(--bg)] shadow-2xl pb-safe"
          onClick={(e) => e.stopPropagation()}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmitQuickPin();
            }}
            className="p-3 flex flex-col gap-2 max-w-xl mx-auto"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="mono text-[9.5px] uppercase text-[var(--live)] font-semibold">
                  Pin Comment · {pendingAnchor.type}
                  {pendingAnchor.line ? ` · L${pendingAnchor.line}` : ""}
                  {pendingAnchor.slideIndex !== undefined
                    ? ` · Slide ${pendingAnchor.slideIndex + 1}`
                    : ""}
                </div>
                {pendingAnchor.quote && (
                  <div className="text-[11px] text-[var(--fg-muted)] truncate mt-0.5">
                    “{pendingAnchor.quote}”
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingAnchor(null);
                  setQuickPinBody("");
                }}
                className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer shrink-0"
                aria-label="Cancel pin"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex items-end gap-2">
              <textarea
                autoFocus
                rows={2}
                value={quickPinBody}
                onChange={(e) => setQuickPinBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleSubmitQuickPin();
                  } else if (e.key === "Escape") {
                    setPendingAnchor(null);
                    setQuickPinBody("");
                  }
                }}
                placeholder="Write a quick note on this pin… (⌘↵ to post)"
                className="sp-textarea resize-none text-[16px] md:text-[12.5px] flex-1"
              />
              <button
                type="submit"
                disabled={quickPinBusy || !quickPinBody.trim()}
                className="sp-btn sp-btn-solid !py-2.5 !px-3.5 shrink-0"
              >
                {quickPinBusy ? "…" : "Post"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Ultra-Slim Auto-Hiding Phone Bottom Bar (< 520px, never in ?embed=1) — pure GPU overlay slide (0px layout shift) */}
      {isPhone && (
        <nav
          className={`${
            floatingChrome
              ? `fixed bottom-0 left-0 right-0 z-20 transition-[transform,opacity] duration-200 ease-out will-change-transform ${
                  chromeVisible
                    ? "translate-y-0 opacity-100"
                    : "translate-y-full opacity-0 pointer-events-none"
                }`
              : "relative shrink-0"
          } border-t border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-sm grid grid-cols-5 pb-safe`}
        >
          <button
            type="button"
            onClick={() => {
              const alreadyPreviewing = viewMode === "preview" && !railOpen && !annotateMode;
              if (alreadyPreviewing && isMarkdown && !isHistorical) {
                toggleMarkdownEditMode();
              } else {
                switchViewMode("preview");
                setRailOpen(false);
                setAnnotateMode(false);
              }
            }}
            aria-label={
              isMarkdown && !isHistorical
                ? markdownEditMode
                  ? "Editing — tap for Reading View"
                  : "Reading — tap to Edit"
                : isMarkdown
                  ? "Rendered"
                  : "Canvas"
            }
            title={
              isMarkdown && !isHistorical
                ? markdownEditMode
                  ? "Editing — tap for Reading View"
                  : "Reading — tap to Edit"
                : isMarkdown
                  ? "Rendered"
                  : "Canvas"
            }
            className={`h-9 flex items-center justify-center gap-1 text-[10px] font-semibold border-r border-[var(--border-subtle)] ${
              viewMode === "preview" && !railOpen && !annotateMode
                ? isMarkdown && markdownEditMode && !isHistorical
                  ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                  : "bg-[var(--bg-subtle)] text-[var(--fg)]"
                : "text-[var(--fg-muted)]"
            }`}
          >
            {isMarkdown && markdownEditMode && !isHistorical ? (
              <Pencil size={14} />
            ) : (
              <Eye size={14} />
            )}
            <span className="sr-only sm:not-sr-only">
              {isMarkdown && markdownEditMode && !isHistorical
                ? "Edit"
                : isMarkdown
                  ? "Read"
                  : "View"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewMode("preview");
              setRailOpen(false);
              setAnnotateMode((v) => !v);
            }}
            aria-label="Pin comment"
            className={`h-9 flex items-center justify-center gap-1 text-[10px] font-semibold border-r border-[var(--border-subtle)] ${
              annotateMode
                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                : "text-[var(--fg-muted)]"
            }`}
          >
            <Pin size={14} />
          </button>

          <button
            type="button"
            onClick={() => {
              setInspectorTab("comments");
              setRailOpen((v) => !v);
            }}
            aria-label="Comments & Inspector"
            className={`h-9 flex items-center justify-center gap-1 text-[10px] font-semibold border-r border-[var(--border-subtle)] ${
              railOpen ? "bg-[var(--bg-subtle)] text-[var(--fg)]" : "text-[var(--fg-muted)]"
            }`}
          >
            <MessageSquare size={14} />
            {openCommentCount > 0 && <span className="mono text-[9.5px]">{openCommentCount}</span>}
          </button>

          <button
            type="button"
            onClick={() => {
              switchViewMode("source");
              setRailOpen(false);
              setAnnotateMode(false);
            }}
            aria-label={isMarkdown ? "Raw Markdown" : "Code"}
            className={`h-9 flex items-center justify-center gap-1 text-[10px] font-semibold border-r border-[var(--border-subtle)] ${
              viewMode === "source" && !railOpen
                ? "bg-[var(--bg-subtle)] text-[var(--fg)]"
                : "text-[var(--fg-muted)]"
            }`}
          >
            <Code2 size={14} />
          </button>

          <button
            type="button"
            onClick={() => setShareOpen(true)}
            aria-label="Share"
            className="h-9 flex items-center justify-center text-[var(--fg-muted)]"
          >
            <Share2 size={14} />
          </button>
        </nav>
      )}

      {/* Google Docs-style Collaborators Popover (who is viewing/editing + Jump/Follow + Rename) */}
      {presenceOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setPresenceOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ top: "calc(env(safe-area-inset-top, 0px) + 44px)" }}
            className="fixed right-2 sm:right-3 w-[calc(100vw-16px)] max-w-[300px] bg-[var(--bg)] border border-[var(--border)] shadow-lg flex flex-col"
          >
            <div className="px-3 py-2 border-b border-[var(--border)] flex items-center justify-between">
              <span className="mono text-[10px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
                In this document ({Math.max(1, collab.presence.length)})
              </span>
              <button
                type="button"
                onClick={() => setPresenceOpen(false)}
                className="p-0.5 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                aria-label="Close collaborators"
              >
                <X size={13} />
              </button>
            </div>

            <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)]">
              {(collab.presence.length > 0
                ? collab.presence
                : [
                    {
                      actorId: collab.selfActorId ?? "self",
                      actorType: "human" as const,
                      label: collab.localActorLabel,
                      color: collab.localColor,
                      activeView: "canvas" as const,
                      updatedAt: Date.now(),
                    },
                  ]
              ).map((actor) => {
                const isSelf = collab.selfActorId
                  ? actor.actorId === collab.selfActorId
                  : actor.actorId === "self";
                const isFollowing = followingActorId === actor.actorId;
                const bg = actor.actorType === "agent" ? "var(--live)" : actor.color;
                return (
                  <div key={actor.actorId} className="px-3 py-2 flex items-center gap-2.5">
                    <span
                      style={{ backgroundColor: bg }}
                      className="w-6 h-6 rounded-full text-white mono text-[9.5px] font-bold flex items-center justify-center shrink-0"
                    >
                      {actorInitials(actor.label, actor.actorType)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-semibold truncate flex items-center gap-1">
                        <span>{actor.label}</span>
                        {isSelf && (
                          <span className="mono text-[9px] text-[var(--fg-muted)] font-normal">
                            (you)
                          </span>
                        )}
                      </div>
                      <div className="mono text-[9.5px] text-[var(--fg-muted)] truncate">
                        {actor.status ||
                          (actor.activeLine
                            ? `Line ${actor.activeLine}`
                            : actor.activeView === "code"
                              ? "Raw / Code"
                              : "Viewing")}
                      </div>
                    </div>
                    {!isSelf && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isFollowing) {
                            setFollowingActorId(null);
                          } else {
                            setFollowingActorId(actor.actorId);
                            if (actor.activeLine) {
                              setJumpToLine((prev) => ({
                                line: actor.activeLine!,
                                nonce: (prev?.nonce ?? 0) + 1,
                              }));
                            }
                          }
                          setPresenceOpen(false);
                        }}
                        className={`sp-btn !py-1 !px-2 !text-[10px] shrink-0 ${
                          isFollowing ? "sp-btn-solid" : "sp-btn-ghost"
                        }`}
                      >
                        {isFollowing ? "Following" : "Jump"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (nameDraft.trim()) {
                  collab.sendPresence({ label: nameDraft.trim() });
                  setPresenceOpen(false);
                }
              }}
              className="p-2.5 border-t border-[var(--border)] bg-[var(--bg-subtle)] flex flex-col gap-1.5"
            >
              <label className="mono text-[9.5px] uppercase tracking-wider text-[var(--fg-muted)]">
                Your name ({shortActorLabel(collab.localActorLabel)})
              </label>
              <div className="flex gap-1.5">
                <input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="Anonymous Narwhal"
                  className="sp-input !py-1 !px-2 text-[16px] md:text-[11px]"
                />
                <button type="submit" className="sp-btn sp-btn-solid !py-1 !px-2.5 !text-[10.5px]">
                  Save
                </button>
              </div>
            </form>
            <div className="px-2.5 py-1.5 border-t border-[var(--border)] flex items-center justify-between mono text-[9.5px] text-[var(--fg-muted)]">
              <span>Navuln Atelier</span>
              <span>v{appVersion}</span>
            </div>
          </div>
        </div>
      )}

      {/* Share Dialog (Visibility + Custom Slug + Safe Clipboard Fallback) */}
      {shareOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShareOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[var(--bg)] border border-[var(--border)] p-5 flex flex-col gap-4 pb-safe"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold m-0">Share Artifact</h2>
              <button
                type="button"
                onClick={() => setShareOpen(false)}
                className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["private", "Private", Lock],
                  ["unlisted", "Unlisted", Globe],
                  ["public", "Public", Globe],
                ] as const
              ).map(([vis, label, Icon]) => (
                <button
                  key={vis}
                  type="button"
                  onClick={() => handleUpdateShare(vis)}
                  className={`p-2.5 border text-left cursor-pointer flex items-center gap-2 ${
                    artifact.visibility === vis
                      ? "border-[var(--fg)] bg-[var(--bg-subtle)]"
                      : "border-[var(--border)]"
                  }`}
                >
                  <Icon size={13} />
                  <span className="text-[12px] font-semibold">{label}</span>
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (shareSlugDraft.trim() && shareSlugDraft.trim() !== artifact.slug) {
                  handleUpdateShare(artifact.visibility, shareSlugDraft.trim());
                }
              }}
              className="flex flex-col gap-1.5"
            >
              <label className="text-[11px] font-semibold text-[var(--fg-muted)]">
                Custom slug
              </label>
              <div className="flex gap-1.5">
                <input
                  value={shareSlugDraft}
                  onChange={(e) => setShareSlugDraft(e.target.value)}
                  className="sp-input mono text-[16px] md:text-[11.5px]"
                />
                <button
                  type="submit"
                  disabled={shareSlugDraft.trim() === artifact.slug}
                  className="sp-btn sp-btn-ghost !px-3"
                >
                  Save
                </button>
              </div>
              {shareError && <div className="mono text-[10.5px] text-[var(--danger)]">{shareError}</div>}
            </form>

            {artifact.visibility !== "private" ? (
              <div className="flex flex-col gap-2">
                <div className="text-[11px] text-[var(--fg-muted)]">
                  Read-only public link (opaque-origin sandboxed):
                </div>
                <div className="flex gap-1.5">
                  <input readOnly value={shareUrl} className="sp-input mono text-[16px] md:text-[11px]" />
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyText(shareUrl);
                      if (ok) {
                        setShareCopied(true);
                        setTimeout(() => setShareCopied(false), 1800);
                      }
                    }}
                    className="sp-btn sp-btn-solid !px-3"
                  >
                    {shareCopied ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-[11.5px] text-[var(--fg-muted)]">
                Switch to <strong>Unlisted</strong> or <strong>Public</strong> to enable{" "}
                <code className="mono">/s/{artifact.slug}</code>.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
