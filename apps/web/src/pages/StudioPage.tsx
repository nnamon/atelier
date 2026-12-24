import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AnnotationAnchor,
  AnnotationThread,
  ArtifactDetail,
  KvEntry,
  PresenceActor,
  TreeDiff,
} from "@atelier/shared";
import {
  ArrowLeft,
  BookOpen,
  Code2,
  Copy,
  Download,
  Eye,
  FolderInput,
  Globe,
  History,
  Info,
  Link2,
  ListTree,
  MessageSquare,
  Moon,
  MoreHorizontal,
  MousePointer2,
  Pencil,
  Pin,
  Printer,
  Share2,
  Star,
  Sun,
  TextCursorInput,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.js";
import { actorInitials, shortActorLabel } from "../lib/actor.js";
import { copyText } from "../lib/clipboard.js";
import { markdownReference, uniqueFilename } from "../lib/fileDrop.js";
import { errorMessage } from "../lib/format.js";
import { findTaskMarks, urlResolver } from "../lib/markdown.js";
import { goBack, Link, navigate, projectPath, studioPath } from "../lib/nav.js";
import { setPageCommands, type PaletteCommand } from "../lib/overlays.js";
import { usePref } from "../lib/prefs.js";
import { useCollabRoom } from "../lib/useCollab.js";
import { useScrollChrome } from "../lib/useScrollChrome.js";
import { useWorkspace } from "../lib/workspace.js";
import type { ReadingAnchor } from "../lib/readingAnchor.js";
import { Centered, Dialog, isDialogOpen, Menu, toast, type MenuItem } from "../components/ui.js";
import { MoveToProjectDialog } from "../components/workspace/ArtifactItems.js";
import { ShareDialog } from "../components/studio/ShareDialog.js";
import type { Heading } from "../components/MarkdownView.js";
import type { DiagramHandle } from "../components/DiagramView.js";
import type { SandboxHandle } from "../components/SandboxView.js";
import { InspectorPanel, type InspectorTab } from "../components/InspectorPanel.js";

const MarkdownView = React.lazy(() =>
  import("../components/MarkdownView.js").then((m) => ({ default: m.MarkdownView }))
);
const DeckView = React.lazy(() => import("../components/DeckView.js").then((m) => ({ default: m.DeckView })));
const DiagramView = React.lazy(() => import("../components/DiagramView.js").then((m) => ({ default: m.DiagramView })));
const SandboxView = React.lazy(() => import("../components/SandboxView.js").then((m) => ({ default: m.SandboxView })));
const RevisionDiffView = React.lazy(() =>
  import("../components/RevisionDiffView.js").then((m) => ({ default: m.RevisionDiffView }))
);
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
  /** Comment thread to open on arrival (`?thread=`). */
  threadId?: string;
  embedMode: boolean;
  theme: "light" | "dark";
  appVersion: string;
  onToggleTheme: () => void;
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
  threadId,
  embedMode,
  theme,
  appVersion,
  onToggleTheme,
}) => {
  const workspace = useWorkspace();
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

  const [railOpen, setRailOpen] = useState(false);
  // "auto" opens the panel only when there are comments to read; an explicit toggle is remembered.
  const [railPref, setRailPref] = usePref<"auto" | "open" | "closed">("atelier_rail", "auto");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("comments");
  const [shareOpen, setShareOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [trashed, setTrashed] = useState(false);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [jumpToHeading, setJumpToHeading] = useState<{ slug: string; nonce: number } | null>(null);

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
  /** Artifact whose arrival state (panel, linked thread) has been applied. */
  const openedFor = useRef<string | null>(null);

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
    setTrashed(false);
    setTitleDraft(null);
    setHeadings([]);
    setOutlineOpen(false);
    openedFor.current = null;
  }, [idOrSlug]);

  const fetchBundle = useCallback(
    async (versionOverride?: number, preserveLiveFiles = false) => {
      try {
        const res = await api.getArtifact(idOrSlug, versionOverride);
        setArtifact(res.artifact);
        if (openedFor.current !== res.artifact.id) {
          openedFor.current = res.artifact.id;
          const linked = threadId && res.annotations.some((a) => a.id === threadId) ? threadId : null;
          if (linked) {
            setActiveAnnotationId(linked);
            setFocusNonce((n) => n + 1);
          }
          const hasOpen = res.annotations.some((a) => a.status === "open");
          const wide = !embedMode && window.innerWidth >= 1024;
          setInspectorTab("comments");
          setRailOpen(wide && (Boolean(linked) || railPref === "open" || (railPref === "auto" && hasOpen)));
        }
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
    // railPref only matters on arrival, so changing it must not refetch.
    [idOrSlug, threadId, embedMode]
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
        if (ev === "trashed") {
          setTrashed(true);
          return;
        }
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
      toast(res.saved ? `Saved v${res.artifact.latestVersion}` : "Already saved");
    } catch (err) {
      toast(errorMessage(err, "Could not save"), { error: true });
    } finally {
      setSaving(false);
    }
  }, [artifact, fetchBundle]);

  const toggleRail = useCallback(() => {
    setRailOpen(!railOpen);
    if (isDesktop) setRailPref(railOpen ? "closed" : "open");
  }, [railOpen, isDesktop, setRailPref]);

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
      if (e.metaKey || e.ctrlKey || e.altKey || isDialogOpen()) return;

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
        toggleRail();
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
  }, [handleSaveCheckpoint, viewMode, artifact?.kind, viewingVersion, switchViewMode, captureReadingAnchor, toggleRail]);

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
      toast(watchers > 0 ? "Comment sent to your agent" : "Comment added");
    } catch (err) {
      toast(errorMessage(err, "Could not post the comment"), { error: true });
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

  const act = async (action: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    try {
      await action();
      return true;
    } catch (err) {
      toast(errorMessage(err, fallback), { error: true });
      return false;
    }
  };

  const restoreVersion = async (version: number) => {
    if (!artifact) return;
    const ok = await act(
      () => api.restoreRevision(artifact.id, version, collab.localActorLabel),
      "Could not restore that version"
    );
    if (!ok) return;
    setDiffRange(null);
    setViewingVersion(undefined);
    await fetchBundle(undefined, false);
    toast(`Restored v${version}`);
  };

  const renameCancelled = useRef(false);
  const saveTitle = async () => {
    const title = titleDraft?.trim();
    const cancelled = renameCancelled.current;
    renameCancelled.current = false;
    setTitleDraft(null);
    if (cancelled || !artifact || !title || title === artifact.title) return;
    if (await act(() => api.updateArtifact(artifact.id, { title }), "Could not rename")) {
      await fetchBundle(viewingVersion, true);
    }
  };

  const resolveUrl = useMemo(
    () => urlResolver(artifact?.assets ?? [], artifact?.projectFiles ?? []),
    [artifact?.assets, artifact?.projectFiles]
  );

  const insertFiles = useCallback(
    async (files: File[]): Promise<string> => {
      if (!artifact) return "";
      const taken = new Set(artifact.assets.map((a) => a.filename));
      const refs: string[] = [];
      for (const file of files) {
        const name = uniqueFilename(file.name || "image.png", taken);
        try {
          const { asset } = await api.uploadAsset(artifact.id, new File([file], name, { type: file.type }));
          taken.add(asset.filename);
          refs.push(markdownReference(asset.filename, asset.mimeType));
        } catch (err) {
          toast(`${name}: ${errorMessage(err, "upload failed")}`, { error: true });
        }
      }
      await fetchBundle(undefined, true);
      return refs.join("\n");
    },
    [artifact, fetchBundle]
  );

  const toggleTask = useCallback(
    (index: number, total: number) => {
      const ytext = artifact && collab.getYText(artifact.entryFile);
      if (!ytext) return;
      const src = ytext.toString();
      const marks = findTaskMarks(src);
      // If the two parsers ever disagree about what is a task, editing by index would hit the wrong line.
      if (marks.length !== total) {
        toast("Edit the document to change this checkbox", { error: true });
        return;
      }
      const at = marks[index]!;
      ytext.doc!.transact(() => {
        ytext.delete(at, 1);
        ytext.insert(at, src[at] === " " ? "x" : " ");
      });
    },
    [artifact?.entryFile, collab.getYText]
  );

  const isHistorical = viewingVersion !== undefined;

  const showQuickPinSheet = Boolean(pendingAnchor && !isDesktop && !railOpen);
  const isObsidianReader = Boolean(isMarkdown && viewMode === "preview");
  const isScrollableSandbox = Boolean(
    (artifact?.kind === "html" || artifact?.kind === "react") && viewMode === "preview"
  );

  // Use zero-reflow GPU transform overlays for ALL auto-hiding chrome (Obsidian Markdown + scrollable HTML/React).
  // Annotate mode pins the overlay visible via useScrollChrome without changing layout geometry (0px shift!).
  const floatingChrome =
    (isObsidianReader || isScrollableSandbox) &&
    !followedActor &&
    !isHistorical &&
    !diffRange &&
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

  const copyLink = async (path: string) => {
    const ok = await copyText(location.origin + path);
    toast(ok ? "Copied link" : "Your browser blocked the clipboard", { error: !ok });
  };
  const openPanel = (tab: InspectorTab) => {
    setInspectorTab(tab);
    setRailOpen(true);
  };
  const canPrint = isMarkdown || isMarkdownDeck;
  // The workspace list is live, so starring elsewhere shows here too.
  const starred = workspace.artifacts.find((a) => a.id === artifact?.id)?.starred ?? artifact?.starred ?? false;

  const menuItems: MenuItem[] = !artifact
    ? []
    : [
        ...(isPhone || isCompactEmbed
          ? [
              {
                label: theme === "dark" ? "Light theme" : "Dark theme",
                icon: theme === "dark" ? <Sun size={13} /> : <Moon size={13} />,
                onSelect: onToggleTheme,
              },
            ]
          : []),
        ...(headings.length >= 3 && isMarkdown && viewMode === "preview" && !markdownEditMode
          ? [{ label: "Outline", icon: <ListTree size={13} />, onSelect: () => setOutlineOpen(true) }]
          : []),
        { label: "Version history", icon: <History size={13} />, onSelect: () => openPanel("history") },
        { label: "Details and export", icon: <Info size={13} />, onSelect: () => openPanel("export") },
        "divider",
        { label: "Rename", icon: <TextCursorInput size={13} />, onSelect: () => setTitleDraft(artifact.title) },
        { label: "Move to project…", icon: <FolderInput size={13} />, onSelect: () => setMoving(true) },
        {
          label: starred ? "Remove star" : "Star",
          icon: <Star size={13} />,
          onSelect: () => void workspace.star({ id: artifact.id, starred }),
        },
        { label: "Duplicate", icon: <Copy size={13} />, onSelect: () => void workspace.duplicate(artifact.id) },
        "divider",
        { label: "Copy studio link", icon: <Link2 size={13} />, onSelect: () => void copyLink(studioPath(artifact.slug)) },
        ...(artifact.visibility !== "private"
          ? [
              {
                label: "Copy public link",
                icon: <Globe size={13} />,
                onSelect: () => void copyLink(`/s/${encodeURIComponent(artifact.slug)}`),
              },
            ]
          : []),
        {
          label: "Download HTML",
          icon: <Download size={13} />,
          href: `/api/artifacts/${encodeURIComponent(artifact.id)}/export/html`,
        },
        ...(canPrint
          ? [
              {
                label: "Print or save as PDF",
                icon: <Printer size={13} />,
                onSelect: () => {
                  setViewMode("preview");
                  setMarkdownEditMode(false);
                  // One frame for the printable view to mount.
                  setTimeout(() => window.print(), 120);
                },
              },
            ]
          : []),
        "divider",
        {
          label: "Move to Trash",
          icon: <Trash2 size={13} />,
          danger: true,
          onSelect: async () => {
            const project = artifact.project;
            if (await workspace.trash(artifact)) navigate(project ? projectPath(project) : "/", { replace: true });
          },
        },
      ];

  const commandsRef = useRef<() => PaletteCommand[]>(() => []);
  commandsRef.current = () => [
    ...menuItems.flatMap((item, i) =>
      item !== "divider" && item.onSelect
        ? [{ id: `menu:${i}`, section: "This artifact", label: item.label, run: item.onSelect }]
        : []
    ),
    { id: "share", section: "This artifact", label: "Share", run: () => setShareOpen(true) },
    ...(isMarkdown && viewMode === "preview" && !markdownEditMode
      ? headings.map((h, i) => ({
          id: `heading:${i}`,
          section: "On this page",
          label: h.text,
          run: () => setJumpToHeading({ slug: h.slug, nonce: Date.now() }),
        }))
      : []),
  ];
  useEffect(() => {
    setPageCommands(() => commandsRef.current());
    return () => setPageCommands(null);
  }, []);

  if (trashed && artifact) {
    return (
      <Centered>
        <div className="text-[15px] font-semibold text-[var(--fg)]">“{artifact.title}” is in Trash</div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={async () => {
              if (await act(() => api.untrashArtifact(artifact.id), "Could not restore")) {
                setTrashed(false);
                await fetchBundle(undefined, false);
              }
            }}
            className="sp-btn sp-btn-solid sp-btn-lg"
          >
            Restore
          </button>
          <Link to="/" className="sp-btn sp-btn-ghost sp-btn-lg no-underline">
            Go home
          </Link>
        </div>
      </Centered>
    );
  }

  if (loading && !artifact) return null;

  if (error || !artifact) {
    return (
      <Centered>
        <div className="text-[15px] font-semibold text-[var(--fg)]">{error ?? "Artifact not found"}</div>
        <Link to="/" className="sp-btn sp-btn-ghost sp-btn-lg no-underline">
          Go home
        </Link>
      </Centered>
    );
  }

  const openCommentCount = annotations.filter((a) => a.status === "open").length;
  const projectName = workspace.projects.find((p) => p.slug === artifact.project)?.name ?? artifact.project;
  const showEditor = viewMode === "source" || viewMode === "split";
  const showStage = viewMode === "preview" || viewMode === "split";

  const renderInspector = () => {
    // A drawer covers the document, so anything that shows something in the document closes it.
    const reveal = () => {
      if (!isDesktop) setRailOpen(false);
    };
    return (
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
          reveal();
        }}
        onRefresh={() => fetchBundle(viewingVersion, true)}
        onRestoreVersion={async (v) => {
          reveal();
          await restoreVersion(v);
        }}
        onSelectVersion={(v) => {
          setDiffRange(null);
          setViewingVersion(v);
          reveal();
        }}
        onCompareVersions={(from, to) => {
          setDiffRange({ from, to });
          reveal();
        }}
        activeDiffRange={diffRange}
        onCloseDiff={() => setDiffRange(null)}
        viewingVersion={viewingVersion}
        appVersion={appVersion}
        onCapturePng={!isMarkdown && !isMarkdownDeck ? handleCapturePng : undefined}
        onPinnedCommentPosted={isDesktop ? undefined : reveal}
        onClose={toggleRail}
      />
    );
  };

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
              onInsertFiles={insertFiles}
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
          resolveUrl={resolveUrl}
          onToggleTask={isHistorical ? undefined : toggleTask}
          onHeadings={setHeadings}
          jumpToHeading={jumpToHeading}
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
          resolveUrl={resolveUrl}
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
      const version = artifact.latestVersion;
      const isLatest = !isHistorical && currentEntryContent === artifact.files[artifact.entryFile];
      const wantsPicture = isLatest && !artifact.previews.some((p) => p.theme === theme && p.version === version);
      return (
        <DiagramView
          ref={diagramRef}
          kind={artifact.kind as "mermaid" | "svg"}
          content={currentEntryContent}
          slug={artifact.slug}
          theme={theme}
          onPicture={
            wantsPicture
              ? (image) => void api.savePreview(artifact.id, image, { theme, version, viewportWidth: 960 }).catch(() => {})
              : undefined
          }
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
        data-noprint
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
            onClick={() => goBack(artifact.project ? projectPath(artifact.project) : "/")}
            className={`sp-icon-btn ${isPhone ? "!w-10 !h-10" : ""}`}
            title="Back"
            aria-label="Back"
          >
            <ArrowLeft size={15} />
          </button>

          <div className="min-w-0 flex items-center gap-1.5">
            {artifact.project && viewportWidth >= 760 && titleDraft === null && (
              <>
                <Link
                  to={projectPath(artifact.project)}
                  className="text-[12.5px] text-[var(--fg-muted)] no-underline hover:text-[var(--fg)] truncate max-w-[160px] shrink-0"
                >
                  {projectName}
                </Link>
                <span className="text-[var(--fg-muted)] shrink-0">/</span>
              </>
            )}
            {titleDraft === null ? (
              <button
                type="button"
                onClick={() => setTitleDraft(artifact.title)}
                title={`${artifact.title} (click to rename)`}
                className="text-[12.5px] font-semibold truncate cursor-text px-1 -mx-1 rounded-[2px] hover:bg-[var(--bg-subtle)]"
              >
                {artifact.title}
              </button>
            ) : (
              <input
                autoFocus
                value={titleDraft}
                maxLength={200}
                aria-label="Title"
                onFocus={(e) => e.target.select()}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void saveTitle()}
                onKeyDown={(e) => {
                  renameCancelled.current = e.key === "Escape";
                  if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
                }}
                className="sp-input !py-1 !px-1.5 !w-[min(44vw,360px)] font-semibold"
              />
            )}
            {!isCompactEmbed && !isPhone && (
              <button
                type="button"
                onClick={() => openPanel("history")}
                className="text-[11.5px] px-1 text-[var(--fg-muted)] hover:text-[var(--fg)] shrink-0 cursor-pointer"
                title="Version history"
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
                className="mono text-[11px] px-1.5 py-0.5 border border-[var(--fg)] bg-[var(--fg)] text-[var(--bg)] rounded-[2px] shrink-0 cursor-pointer"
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
                className={isCompactEmbed ? "!px-1.5 !text-[11px]" : undefined}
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
                className={isCompactEmbed ? "!px-1.5 !text-[11px]" : undefined}
              >
                {isMarkdown ? "Raw" : "Code"}
              </button>
            </div>
          </div>
        )}

        {/* Right: Presence + Annotate + Comments + Theme + Share */}
        <div className={`flex items-center ${isCompactEmbed ? "gap-1" : "gap-1.5"} shrink-0`}>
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
                      isPhone ? "w-5 h-5 text-[9px]" : "w-6 h-6 text-[11px]"
                    } rounded-full text-white mono font-bold inline-flex items-center justify-center ring-2 ${
                      isFollowing ? "ring-[var(--live)] scale-110" : "ring-[var(--bg)]"
                    }`}
                  >
                    {actorInitials(actor.label, actor.actorType)}
                  </span>
                );
              })}
              {collab.presence.length > (isPhone ? 3 : 5) && (
                <span className="w-5 h-5 rounded-full bg-[var(--bg-subtle)] border border-[var(--border)] text-[var(--fg)] mono text-[9px] font-bold inline-flex items-center justify-center ring-2 ring-[var(--bg)]">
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
                onClick={toggleRail}
                className={`sp-btn sp-btn-ghost ${isCompactEmbed ? "!px-1.5 !py-1.5" : "!py-1.5"}`}
                title="Toggle Comments & Inspector (R)"
              >
                <MessageSquare size={12} />
                {isDesktop && <span>Comments</span>}
                {openCommentCount > 0 && (
                  <span>{openCommentCount}</span>
                )}
              </button>
            </>
          )}

          <Menu
            label="More actions"
            items={menuItems}
            className={`sp-btn sp-btn-ghost ${isPhone ? "min-h-[36px] min-w-[36px] !px-2" : isCompactEmbed ? "!px-1.5 !py-1.5" : "!px-2 !py-1.5"}`}
          >
            <MoreHorizontal size={13} />
          </Menu>

          {!isPhone && !isCompactEmbed && (
            <button
              type="button"
              onClick={onToggleTheme}
              className="sp-btn sp-btn-ghost !px-2 !py-1.5"
              aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
              title={theme === "dark" ? "Light theme" : "Dark theme"}
            >
              {theme === "dark" ? <Sun size={13} /> : <Moon size={13} />}
            </button>
          )}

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
            className="sp-btn sp-btn-ghost !py-0.5 !px-2 !text-[11px]"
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
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
            >
              Show changes
            </button>
            <button
              type="button"
              onClick={() => void restoreVersion(viewingVersion)}
              className="sp-btn sp-btn-solid !py-1 !px-2 !text-[11px]"
            >
              Restore v{viewingVersion}
            </button>
            <button
              type="button"
              onClick={() => setViewingVersion(undefined)}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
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
            <React.Suspense fallback={null}>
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
              onRestoreVersion={restoreVersion}
              onClose={() => setDiffRange(null)}
              resolveUrl={resolveUrl}
            />
            </React.Suspense>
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
                      onInsertFiles={isMarkdown || isMarkdownDeck ? insertFiles : undefined}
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
                  <React.Suspense fallback={null}>{renderPrimaryStage()}</React.Suspense>
                </div>
              )}
            </>
          )}
        </div>

        {/* Desktop Docked Inspector Rail (>= 1024px and not ?embed=1) */}
        {railOpen && isDesktop && (
          <aside data-noprint className="w-[356px] shrink-0 h-full border-l border-[var(--border)] bg-[var(--bg)]">
            {renderInspector()}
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
              {renderInspector()}
            </div>
          </div>
        )}
      </div>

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
                <div className="mono text-[11px] uppercase text-[var(--live)] font-semibold">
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
          data-noprint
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
            className={`h-9 flex items-center justify-center gap-1 text-[11px] font-semibold border-r border-[var(--border-subtle)] ${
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
            className={`h-9 flex items-center justify-center gap-1 text-[11px] font-semibold border-r border-[var(--border-subtle)] ${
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
            className={`h-9 flex items-center justify-center gap-1 text-[11px] font-semibold border-r border-[var(--border-subtle)] ${
              railOpen ? "bg-[var(--bg-subtle)] text-[var(--fg)]" : "text-[var(--fg-muted)]"
            }`}
          >
            <MessageSquare size={14} />
            {openCommentCount > 0 && <span className="mono text-[11px]">{openCommentCount}</span>}
          </button>

          <button
            type="button"
            onClick={() => {
              switchViewMode("source");
              setRailOpen(false);
              setAnnotateMode(false);
            }}
            aria-label={isMarkdown ? "Raw Markdown" : "Code"}
            className={`h-9 flex items-center justify-center gap-1 text-[11px] font-semibold border-r border-[var(--border-subtle)] ${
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
              <span className="mono text-[11px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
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
                      className="w-6 h-6 rounded-full text-white mono text-[11px] font-bold flex items-center justify-center shrink-0"
                    >
                      {actorInitials(actor.label, actor.actorType)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-semibold truncate flex items-center gap-1">
                        <span>{actor.label}</span>
                        {isSelf && (
                          <span className="mono text-[11px] text-[var(--fg-muted)] font-normal">
                            (you)
                          </span>
                        )}
                      </div>
                      <div className="mono text-[11px] text-[var(--fg-muted)] truncate">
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
                        className={`sp-btn !py-1 !px-2 !text-[11px] shrink-0 ${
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
              <label className="mono text-[11px] uppercase tracking-wider text-[var(--fg-muted)]">
                Your name ({shortActorLabel(collab.localActorLabel)})
              </label>
              <div className="flex gap-1.5">
                <input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="Anonymous Narwhal"
                  className="sp-input !py-1 !px-2 text-[16px] md:text-[11px]"
                />
                <button type="submit" className="sp-btn sp-btn-solid !py-1 !px-2.5 !text-[11px]">
                  Save
                </button>
              </div>
            </form>
            <div className="px-2.5 py-1.5 border-t border-[var(--border)] flex items-center justify-between mono text-[11px] text-[var(--fg-muted)]">
              <span>Navuln Atelier</span>
              <span>v{appVersion}</span>
            </div>
          </div>
        </div>
      )}

      {shareOpen && (
        <ShareDialog
          artifact={artifact}
          onSaved={(saved) => {
            setArtifact((prev) => prev && { ...prev, ...saved, files: prev.files });
            void workspace.refresh();
            // Same page, new name: keep the address bar and history in step without a reload.
            if (saved.slug !== artifact.slug) {
              window.history.replaceState(
                window.history.state,
                "",
                `${studioPath(saved.slug)}${window.location.search}`
              );
            }
          }}
          onClose={() => setShareOpen(false)}
        />
      )}
      {moving && (
        <MoveToProjectDialog
          artifact={artifact}
          onClose={() => setMoving(false)}
        />
      )}
      {outlineOpen && (
        <Dialog label="Outline" title="Outline" onClose={() => setOutlineOpen(false)} className="sm:max-w-sm">
          <div className="px-2 pb-3">
            {headings.map((h, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  setOutlineOpen(false);
                  setJumpToHeading({ slug: h.slug, nonce: Date.now() });
                }}
                style={{ paddingLeft: h.level * 14 }}
                className="md-outline-item !text-[13.5px] !py-2"
              >
                {h.text}
              </button>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
};
