import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  locateComments,
  quoteOf,
  type AnnotationAnchor,
  type AnnotationThread,
  type PresenceActor,
  type Quote,
  type VersionDiff,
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
import { api, ApiError } from "../lib/api.js";
import { actorInitials, shortActorLabel } from "../lib/actor.js";
import { artifactLoader } from "../lib/artifactLoader.js";
import { copyText } from "../lib/clipboard.js";
import type { CollabTrouble } from "../lib/collabSession.js";
import { commentDraft, hasDraft, useDraft } from "../lib/drafts.js";
import { markdownReference, uniqueFilename } from "../lib/fileDrop.js";
import { errorMessage, MOD } from "../lib/format.js";
import { keepKeyboard, keyName } from "../lib/keyboard.js";
import { findTaskMarks } from "../lib/markdown.js";
import { useUrlResolver } from "../lib/markdownEnhance.js";
import { goBack, Link, navigate, projectPath, studioPath } from "../lib/nav.js";
import { setPageCommands, type PaletteCommand } from "../lib/overlays.js";
import { lazyPart } from "../lib/parts.js";
import { hasSlide, placeOfStep, useSlide } from "../lib/places.js";
import { usePref } from "../lib/prefs.js";
import { print } from "../lib/print.js";
import { useServerData } from "../lib/serverData.js";
import { onStorageChanged } from "../lib/sharedStorage.js";
import { useCollabRoom } from "../lib/useCollab.js";
import { usePageBar } from "../lib/usePageBar.js";
import { useReadingPlace } from "../lib/useReadingPlace.js";
import { useScrollChrome } from "../lib/useScrollChrome.js";
import { uploadAll, type LocalFile } from "../lib/uploads.js";
import { useWorkspace } from "../lib/workspace.js";
import { Centered, Dialog, isDialogOpen, Menu, toast, Unreachable, type MenuItem } from "../components/ui.js";
import { MoveToProjectDialog } from "../components/workspace/ArtifactItems.js";
import { ShareDialog } from "../components/studio/ShareDialog.js";
import type { Heading } from "../components/MarkdownView.js";
import type { DiagramHandle } from "../components/DiagramView.js";
import type { SandboxHandle } from "../components/SandboxView.js";
import { InspectorPanel, type InspectorTab } from "../components/InspectorPanel.js";

const MarkdownView = lazyPart(() => import("../components/MarkdownView.js").then((m) => m.MarkdownView));
const DeckView = lazyPart(() => import("../components/DeckView.js").then((m) => m.DeckView));
const DiagramView = lazyPart(() => import("../components/DiagramView.js").then((m) => m.DiagramView));
const SandboxView = lazyPart(() => import("../components/SandboxView.js").then((m) => m.SandboxView));
const RevisionDiffView = lazyPart(() => import("../components/RevisionDiffView.js").then((m) => m.RevisionDiffView));
const CollabEditor = lazyPart(() => import("../components/CollabEditor.js").then((m) => m.CollabEditor));
const ObsidianMarkdownEditor = lazyPart(() =>
  import("../components/ObsidianMarkdownEditor.js").then((m) => m.ObsidianMarkdownEditor)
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

const NO_ANNOTATIONS: AnnotationThread[] = [];

/** `label` stands next to the title while the trouble lasts, `detail` is said once when someone's text is at stake. */
function describeTrouble(trouble: CollabTrouble): { label: string; detail: string } {
  switch (trouble.kind) {
    case "offline":
      return { label: "Offline", detail: "Cannot reach the server. Your edits are saved locally and will sync when it reconnects." };
    case "blocked":
      return {
        label: "No live connection",
        detail:
          "The server is reachable, but live editing could not connect via WebSocket. Ensure your reverse proxy forwards WebSocket upgrades and ATELIER_PUBLIC_URL matches this origin.",
      };
    case "signed-out":
      return { label: "Signed out", detail: "Session expired. Sign in from another tab to save your edits." };
    case "too-large":
      return { label: "Too large to save", detail: "Document exceeds the maximum size limit. Shorten or split it to save." };
    case "not-saved":
      return { label: `Not saved: ${trouble.reason}`, detail: `Edits not saved: ${trouble.reason}.` };
  }
}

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

  const load = useMemo(() => artifactLoader(idOrSlug), [idOrSlug]);
  const { data: bundle, error, isUnreachable, reload: refresh } = useServerData(load, [load]);
  const artifact = bundle?.artifact ?? null;
  /** How often something stored in the artifact changed since this page opened. */
  const [storedChanges, setStoredChanges] = useState(0);

  const [viewMode, setViewMode] = useState<ViewMode>("preview");
  const [markdownEditMode, setMarkdownEditMode] = useState(false);
  /** Edit was chosen before the live text or the editor arrived. Until they do, what is read stays on screen. */
  const [isEditPending, setEditPending] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  /** The past version on screen, or null for the live text. */
  const [past, setPast] = useState<{ version: number; files: Record<string, string> } | null>(null);
  const wantedVersion = useRef<number | undefined>(undefined);
  const isHistorical = past !== null;
  const [diffRange, setDiffRange] = useState<{ from: number; to: number } | null>(null);
  const [customDiff, setCustomDiff] = useState<VersionDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [slideIndex, setSlideIndex] = useSlide(idOrSlug);

  const [annotateMode, setAnnotateMode] = useState(false);
  const [pendingAnchor, setPendingAnchor] = useDraft<AnnotationAnchor | null>(`pin:${idOrSlug}`, null);
  const [quickPinBody, setQuickPinBody] = useDraft(`pin-text:${idOrSlug}`, "");
  const [quickPinBusy, setQuickPinBusy] = useState(false);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  /** The comment that somebody wants to see. The view that shows it clears this, or it would go there again after each switch. */
  const [wantedComment, setWantedComment] = useState<string | null>(null);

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

  const [followingActorId, setFollowingActorId] = useState<string | null>(null);
  /** The line to go to, until a view did. In the code, `words` are selected. */
  const [jumpTo, setJumpTo] = useState<{ line: number; words?: Quote } | null>(null);
  const onJumped = useCallback(() => setJumpTo(null), []);
  const [showPointers, setShowPointers] = useState(true);
  const [presenceOpen, setPresenceOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  const sandboxRef = useRef<SandboxHandle>(null);
  const diagramRef = useRef<DiagramHandle>(null);
  /** Artifact whose arrival state (panel, linked thread) has been applied. */
  const openedFor = useRef<string | null>(null);

  const isMarkdown = artifact?.kind === "markdown";
  const isMarkdownDeck = artifact?.kind === "deck" && !/\.(tsx|ts|jsx|js)$/i.test(artifact.entryFile);
  const isDiagram = artifact?.kind === "mermaid" || artifact?.kind === "svg";
  const isWebPage = artifact !== null && !isMarkdown && !isMarkdownDeck && !isDiagram;

  const reading = useReadingPlace(isMarkdown ? artifact.id : null);
  const { carryOver, onScroll: rememberPlace } = reading;

  const switchViewMode = useCallback(
    (next: ViewMode | ((prev: ViewMode) => ViewMode)) => {
      carryOver();
      setDiffRange(null);
      setEditPending(false);
      setViewMode(next);
    },
    [carryOver]
  );

  const showChanges = (from: number, to: number) => {
    carryOver();
    setDiffRange({ from, to });
  };

  const showStage = !diffRange && viewMode !== "source";
  /** Brings the artifact itself on screen, instead of only its source or its changes. */
  const showArtifact = useCallback(() => {
    if (!showStage) switchViewMode((mode) => (mode === "source" ? "preview" : mode));
  }, [showStage, switchViewMode]);

  // Reset transient state cleanly when switching between artifacts
  useEffect(() => {
    wantedVersion.current = undefined;
    setPast(null);
    setSelectedFile(null);
    setDiffRange(null);
    setCustomDiff(null);
    setDiffError(null);
    setMarkdownEditMode(false);
    setEditPending(false);
    setAnnotateMode(false);
    setActiveAnnotationId(null);
    setWantedComment(null);
    setFollowingActorId(null);
    setJumpTo(null);
    setPresenceOpen(false);
    setShareOpen(false);
    setTrashed(false);
    setTitleDraft(null);
    setHeadings([]);
    setOutlineOpen(false);
    openedFor.current = null;
  }, [idOrSlug]);

  // Before the first paint, or the panel would push aside a document that is already there.
  useLayoutEffect(() => {
    if (!artifact || openedFor.current === artifact.id) return;
    openedFor.current = artifact.id;
    const linked = annotations.find(({ id }) => id === threadId);
    if (linked) {
      setActiveAnnotationId(linked.id);
      // After a reload somebody may be reading elsewhere by now.
      if (placeOfStep(artifact.id) === undefined && !hasSlide(idOrSlug)) showComment(linked);
    }
    const hasComments = annotations.some((a) => a.status === "open") || hasDraft(commentDraft(artifact.id));
    setInspectorTab("comments");
    setRailOpen(isDesktop && (Boolean(linked) || railPref === "open" || (railPref === "auto" && hasComments)));
  }, [artifact?.id, idOrSlug]);

  /** Shows a past version, or the live text. */
  const showVersion = useCallback(
    async (version?: number) => {
      wantedVersion.current = version;
      setDiffRange(null);
      // The live editor can't show the past.
      if (version === undefined) {
        if (markdownEditMode) carryOver();
        return setPast(null);
      }
      try {
        const { artifact: then } = await api.getArtifact(idOrSlug, { version });
        if (wantedVersion.current !== version) return;
        if (markdownEditMode) carryOver();
        setPast({ version, files: then.files });
      } catch (err) {
        toast(errorMessage(err, `Could not open v${version}`), { error: true });
      }
    },
    [idOrSlug, markdownEditMode, carryOver]
  );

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
    artifactId: artifact && !trashed ? artifact.id : null,
    onArtifactEvent: (event, details) => {
      if (event === "trashed") setTrashed(true);
      else if (event === "kv_updated") {
        setStoredChanges((n) => n + 1);
        onStorageChanged(artifact!.id, details?.key, details?.from);
      } else void refresh();
    },
    onCatchUp: () => {
      void refresh();
      onStorageChanged(artifact!.id);
    },
  });
  const { isSynced } = collab;

  const switchEditMode = useCallback(
    (isEditing: boolean) => {
      carryOver();
      setDiffRange(null);
      setEditPending(false);
      setMarkdownEditMode(isEditing);
    },
    [carryOver]
  );
  const toggleMarkdownEditMode = useCallback(() => {
    if (markdownEditMode || (isSynced && ObsidianMarkdownEditor.isLoaded())) switchEditMode(!markdownEditMode);
    else setEditPending(!isEditPending);
  }, [markdownEditMode, isSynced, isEditPending, switchEditMode]);

  useEffect(() => {
    if (!isEditPending || !isSynced) return;
    let isWanted = true;
    const open = () => isWanted && switchEditMode(true);
    // If the editor can't be loaded, showing it says so.
    void ObsidianMarkdownEditor.load().then(open, open);
    return () => void (isWanted = false);
  }, [isEditPending, isSynced, switchEditMode]);
  const files = useMemo(
    () => past?.files ?? collab.files ?? bundle?.artifact.files ?? {},
    [past, collab.files, bundle]
  );
  const activeFile = (selectedFile !== null && Object.hasOwn(files, selectedFile) ? selectedFile : artifact?.entryFile) ?? "";

  const trouble = collab.trouble && describeTrouble(collab.trouble);
  const isTextAtStake = collab.trouble?.kind === "not-saved" ? collab.hasUnsaved : collab.hasUnsent;
  const warning = isTextAtStake ? trouble?.detail : undefined;
  useEffect(() => {
    if (warning) toast(warning, { error: true });
  }, [warning]);

  // Broadcast own view/file/slide awareness (merged cleanly inside useCollab)
  useEffect(() => {
    collab.sendPresence({
      activeView: viewMode === "preview" ? "canvas" : viewMode === "split" ? "split" : "code",
      activeFile: activeFile || undefined,
      slideIndex: artifact?.kind === "deck" ? (slideIndex ?? 0) : undefined,
    });
  }, [viewMode, activeFile, slideIndex, artifact?.kind, collab.sendPresence]);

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
    if (followedActor.activeFile && Object.hasOwn(files, followedActor.activeFile)) {
      setSelectedFile(followedActor.activeFile);
    }
    if (followedActor.slideIndex !== undefined) {
      setSlideIndex(followedActor.slideIndex);
    }
    if (followedActor.activeLine !== undefined) {
      setJumpTo({ line: followedActor.activeLine });
    }
    if (followedActor.activeView === "code") {
      setViewMode("source");
    } else if (followedActor.activeView === "split" && canSplit) {
      setViewMode("split");
    } else if (followedActor.activeView === "canvas" || followedActor.activeView === "preview") {
      setViewMode("preview");
    }
  }, [followingActorId, followedActor, files, canSplit]);

  // Auto-fallback Split -> Preview if viewport shrinks below split threshold
  useEffect(() => {
    if (viewMode === "split" && !canSplit) {
      setViewMode("preview");
    }
  }, [canSplit, viewMode]);

  const troubleRef = useRef(trouble);
  troubleRef.current = trouble;
  const handleSaveCheckpoint = useCallback(async () => {
    if (!artifact) return;
    setSaving(true);
    try {
      if (!(await collab.whenReceived())) {
        toast(troubleRef.current?.detail ?? "Still syncing your edits. They will save once received.", { error: true });
        return;
      }
      const res = await api.checkpoint(artifact.id, "Manual save");
      toast(res.saved ? `Saved v${res.artifact.latestVersion}` : "Already saved");
      void refresh();
    } catch (err) {
      toast(errorMessage(err, "Could not save"), { error: true });
    } finally {
      setSaving(false);
    }
  }, [artifact?.id, collab.whenReceived, refresh]);

  const toggleRail = useCallback(() => {
    setRailOpen(!railOpen);
    if (isDesktop) setRailPref(railOpen ? "closed" : "open");
  }, [railOpen, isDesktop, setRailPref]);

  // Global keyboard shortcuts (Desktop ergonomics)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && keyName(e) === "s") {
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
        setShareOpen(false);
        setPresenceOpen(false);
      } else if (keyName(e) === "a") {
        showArtifact();
        setAnnotateMode((v) => !v);
      } else if (keyName(e) === "r") {
        toggleRail();
      } else if (keyName(e) === "c") {
        switchViewMode((m) => (m === "source" ? "preview" : "source"));
      } else if (keyName(e) === "e" && isMarkdown && !isHistorical) {
        switchViewMode("preview");
        toggleMarkdownEditMode();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSaveCheckpoint, isMarkdown, isHistorical, switchViewMode, showArtifact, toggleRail, toggleMarkdownEditMode]);

  const filePaths = useMemo(() => Object.keys(files).sort(), [files]);

  const threads = bundle?.annotations ?? NO_ANNOTATIONS;
  /** On a deck, comments follow their words to another slide. */
  const annotations = useMemo(
    () => (isMarkdownDeck ? locateComments(threads, { kind: "deck", entryFile: artifact.entryFile, files }, "all") : threads),
    [threads, isMarkdownDeck, artifact?.entryFile, files]
  );

  const authorsKey = collab.presence.map(({ actorType, label, color }) => `${actorType} ${label} ${color}`).join("\n");
  /** Everybody who is here, for the colours of their comments. What they do doesn't matter, and that changes all the time. */
  const authors = useMemo(() => collab.presence, [authorsKey]);

  // Single canonical 1-based pin numbering shared between canvas markers and Comments panel
  const pinNumbers = useMemo(() => {
    const map = new Map<string, number>();
    let n = 1;
    for (const a of annotations) {
      if (a.status === "open") map.set(a.id, n++);
    }
    return map;
  }, [annotations]);
  /** Those on the main file, which is the one that a document shows. */
  const documentAnnotations = useMemo(
    () => annotations.filter(({ anchor }) => !anchor.filePath || anchor.filePath === artifact?.entryFile),
    [annotations, artifact?.entryFile]
  );

  const isDirty = !isHistorical && collab.hasUnsaved;
  const currentEntryContent = (artifact && files[artifact.entryFile]) ?? "";

  /** Opens the code at what a comment is about. */
  const showInCode = (anchor: AnnotationAnchor) => {
    const { filePath = "", line } = anchor;
    if (!Object.hasOwn(files, filePath)) return toast(`File “${filePath}” no longer exists`);
    carryOver();
    setSelectedFile(filePath);
    setJumpTo(line ? { line, words: quoteOf(anchor) } : null);
    if (showStage) switchViewMode(canSplit ? "split" : "source");
  };
  const onShown = (isThere: boolean) => {
    const anchor = annotations.find(({ id }) => id === wantedComment)?.anchor;
    setWantedComment(null);
    if (isThere || !anchor) return;
    // Agents can comment on code, which may not be seen anywhere. People point at something on the page.
    if (anchor.line && !anchor.selector && !isMarkdown && !isMarkdownDeck) showInCode(anchor);
    else toast(`Comment target is ${isWebPage ? "not currently visible on the page" : "no longer in the document"}`);
  };
  /** Goes to what a comment is about. */
  const showComment = (thread: AnnotationThread) => {
    const { type, filePath } = thread.anchor;
    setActiveAnnotationId(thread.id);
    if (!artifact || type === "general") return;
    const { kind, entryFile } = artifact;
    const isText = isMarkdown || isMarkdownDeck;
    if (isText && filePath && filePath !== entryFile) return showInCode(thread.anchor);
    if (viewMode === "source" && !diffRange) {
      // Somebody who reads the source wants to see it there.
      const [{ anchor }] = locateComments([thread], { kind, entryFile, files }, "all") as [AnnotationThread];
      if (anchor.line) return showInCode({ filePath: entryFile, ...anchor });
      if (isText && anchor.quote) return toast("Comment target is no longer in the document");
    }
    setWantedComment(thread.id);
    showArtifact();
  };
  /** Somebody chose a comment next to what it is about, which should still be on screen with the panel open. */
  const openComment = (id: string) => {
    setActiveAnnotationId(id);
    setWantedComment(id);
    openPanel("comments");
  };

  const handlePickAnchor = useCallback(
    (anchor: AnnotationAnchor) => {
      setPendingAnchor(anchor);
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
      void refresh();
      const watchers = res.notifiedWatchers ?? 0;
      toast(watchers > 0 ? "Comment sent to your agent" : "Comment added");
    } catch (err) {
      toast(errorMessage(err, "Could not post the comment"), { error: true });
    } finally {
      setQuickPinBusy(false);
    }
  }, [artifact?.id, pendingAnchor, quickPinBody, quickPinBusy, collab.localActorLabel, refresh]);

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
    void refresh();
    await showVersion(undefined);
    toast(`Restored v${version}`);
  };

  const renameCancelled = useRef(false);
  const saveTitle = async () => {
    const title = titleDraft?.trim();
    const cancelled = renameCancelled.current;
    renameCancelled.current = false;
    setTitleDraft(null);
    if (cancelled || !artifact || !title || title === artifact.title) return;
    if (await act(() => api.updateArtifact(artifact.id, { title }), "Could not rename")) await refresh();
  };

  const resolveUrl = useUrlResolver(artifact && past ? { ...artifact, files: past.files } : artifact);

  const insertFiles = useCallback(
    async (files: LocalFile[]): Promise<string> => {
      if (!artifact) return "";
      const taken = new Set(artifact.assets.map((a) => a.filename));
      const references = await uploadAll(files, async (file, path) => {
        const name = uniqueFilename(path.replaceAll("/", "_") || "image.png", taken);
        const { asset } = await api.uploadAsset(artifact.id, file, name);
        taken.add(asset.filename);
        return markdownReference(asset.filename, asset.mimeType);
      });
      await refresh();
      return references.join("\n");
    },
    [artifact, refresh]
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

  const showQuickPinSheet = Boolean(pendingAnchor && !isDesktop && !railOpen);

  // The bars float over what is read and slide away while scrolling.
  // Annotate mode pins them via useScrollChrome without changing layout geometry (0px shift!).
  const isReading = viewMode === "preview" && !diffRange;
  const mayFloat = isReading && !followedActor && !isHistorical && !(railOpen && isDesktop);
  const pageBar = usePageBar(isWebPage && mayFloat);
  const floatingChrome = isWebPage ? isReading && pageBar.isFloating : isMarkdown && mayFloat;

  // Auto-hide overlay top & bottom bars when scrolling down to read distraction-free
  // MUST be called unconditionally before any early returns (Rules of Hooks!)
  const { chromeVisible, reportScroll, reveal } = useScrollChrome({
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

  const handleReadingScroll = useCallback(
    (scrollTop: number, maxScrollTop?: number, silent?: boolean) => {
      reportScroll(scrollTop, maxScrollTop, silent);
      rememberPlace();
    },
    [reportScroll, rememberPlace]
  );

  const copyLink = async (path: string) => {
    const ok = await copyText(location.origin + path);
    toast(ok ? "Copied link" : "Your browser blocked the clipboard", { error: !ok });
  };
  const openPanel = (tab: InspectorTab) => {
    setInspectorTab(tab);
    setRailOpen(true);
  };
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
        {
          label: "Print or save as PDF",
          icon: <Printer size={13} />,
          onSelect: () => {
            switchViewMode("preview");
            setMarkdownEditMode(false);
            // One frame for the printable view to mount.
            setTimeout(() => void print(), 120);
          },
        },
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
          run: () => reading.jump(h.slug),
        }))
      : []),
  ];
  useEffect(() => {
    setPageCommands(() => commandsRef.current());
    return () => setPageCommands(null);
  }, []);

  if ((trashed && artifact) || (error instanceof ApiError && error.code === "IN_TRASH")) {
    return (
      <Centered>
        <div className="text-[15px] font-semibold text-[var(--fg)]">
          {artifact ? `“${artifact.title}” is in Trash` : error!.message}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={async () => {
              if (await act(() => api.untrashArtifact(artifact?.id ?? idOrSlug), "Could not restore")) {
                setTrashed(false);
                await refresh();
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

  if (isUnreachable) return <Unreachable />;

  if (error) {
    return (
      <Centered>
        <div className="text-[15px] font-semibold text-[var(--fg)]">{error.message}</div>
        <Link to="/" className="sp-btn sp-btn-ghost sp-btn-lg no-underline">
          Go home
        </Link>
      </Centered>
    );
  }

  if (!artifact) return null;

  const openCommentCount = annotations.filter((a) => a.status === "open").length;
  const projectName = workspace.projects.find((p) => p.slug === artifact.project)?.name ?? artifact.project;
  const showEditor = !diffRange && viewMode !== "preview";
  // Another view of the document. Any other file has a place of its own.
  const isDocumentSource = isMarkdown && activeFile === artifact.entryFile;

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
        diff={customDiff}
        storedChanges={storedChanges}
        presence={collab.presence}
        localActorLabel={collab.localActorLabel}
        activeTab={inspectorTab}
        onTabChange={setInspectorTab}
        pendingAnchor={pendingAnchor}
        onClearPendingAnchor={() => setPendingAnchor(null)}
        activeAnnotationId={activeAnnotationId}
        onFocusAnnotation={(thread) => {
          showComment(thread);
          reveal();
        }}
        onRefresh={refresh}
        onRestoreVersion={async (v) => {
          reveal();
          await restoreVersion(v);
        }}
        onSelectVersion={(v) => {
          void showVersion(v);
          reveal();
        }}
        onCompareVersions={(from, to) => {
          showChanges(from, to);
          reveal();
        }}
        activeDiffRange={diffRange}
        onCloseDiff={() => setDiffRange(null)}
        viewingVersion={past?.version}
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
              activeFile={artifact.entryFile}
              awareness={collab.awareness}
              theme={theme}
              resolveUrl={resolveUrl}
              annotateMode={annotateMode}
              annotations={documentAnnotations}
              pinNumbers={pinNumbers}
              activeAnnotationId={activeAnnotationId}
              wanted={wantedComment}
              onShown={onShown}
              presence={authors}
              remotePresence={remotePresence}
              jumpToLine={jumpTo?.line}
              onJumped={onJumped}
              initialAnchor={reading.anchor}
              onRegisterAnchorCapture={reading.registerCapture}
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
              onSelectAnnotation={openComment}
              onScrollTop={handleReadingScroll}
              floatingHeader={floatingChrome}
            />
          </React.Suspense>
        );
      }
      return (
        <MarkdownView
          content={currentEntryContent}
          source={`${artifact.id} ${past?.version}`}
          theme={theme}
          annotateMode={annotateMode}
          annotations={documentAnnotations}
          presence={authors}
          remotePresence={remotePresence}
          activeFile={artifact.entryFile}
          pinNumbers={pinNumbers}
          activeAnnotationId={activeAnnotationId}
          wanted={wantedComment}
          onShown={onShown}
          jumpToLine={jumpTo?.line}
          onJumped={onJumped}
          initialAnchor={reading.anchor}
          onRegisterAnchorCapture={reading.registerCapture}
          floatingHeader={floatingChrome && viewMode === "preview"}
          onPickAnchor={handlePickAnchor}
          onSelectAnnotation={openComment}
          onScrollTop={handleReadingScroll}
          resolveUrl={resolveUrl}
          onToggleTask={isHistorical ? undefined : toggleTask}
          onHeadings={setHeadings}
          part={reading.part}
          onJump={reading.jump}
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
          annotations={documentAnnotations}
          pinNumbers={pinNumbers}
          activeAnnotationId={activeAnnotationId}
          wanted={wantedComment}
          onShown={onShown}
          presence={authors}
          slideIndex={slideIndex}
          onSlideChange={setSlideIndex}
          resolveUrl={resolveUrl}
          onPickAnchor={handlePickAnchor}
          onSelectAnnotation={openComment}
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
          wanted={wantedComment}
          onShown={onShown}
          presence={authors}
          onPickAnchor={handlePickAnchor}
          onSelectAnnotation={openComment}
        />
      );
    }
    return (
      <SandboxView
        ref={sandboxRef}
        artifactId={artifact.id}
        files={files}
        saved={artifact}
        version={past?.version}
        theme={theme}
        isHidden={!showStage}
        annotateMode={annotateMode}
        showPointers={showPointers}
        annotations={annotations}
        pinNumbers={pinNumbers}
        activeAnnotationId={activeAnnotationId}
        wanted={wantedComment}
        onShown={onShown}
        presence={authors}
        remotePresence={remotePresence}
        onPickAnchor={handlePickAnchor}
        onSelectAnnotation={openComment}
        onPointerMove={(pointerPct) => collab.sendPresence({ pointerPct })}
        onScrollTop={reportScroll}
        onTopEdge={reveal}
        {...pageBar.page}
      />
    );
  };

  return (
    <div className="relative w-full h-full flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden pt-safe">
      {/* Top Swiss Pure Hairline Bar — pure GPU overlay slide when auto-hiding (0px layout shift), static in-flow when pinned */}
      <header
        data-noprint
        onMouseDown={keepKeyboard}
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
                v{past?.version ?? artifact.latestVersion}
              </button>
            )}
            {/* Compact Live Connection Indicator (always visible on all 3 form factors) */}
            <span
              title={
                isHistorical
                  ? "Historical read-only view"
                  : (trouble?.detail ??
                    (collab.isConnected ? `Live synced (${collab.presence.length} online)` : "Reconnecting…"))
              }
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isHistorical
                  ? "bg-[var(--fg-muted)]"
                  : collab.isConnected && !trouble
                    ? "bg-[var(--live)]"
                    : "bg-[var(--warn)]"
              }`}
            />
            {trouble && !isHistorical && (
              <span role="status" title={trouble.detail} className="text-[11.5px] truncate">
                {collab.trouble?.kind === "signed-out" ? (
                  <a href="/" target="_blank" rel="noreferrer" className="text-inherit underline underline-offset-2">
                    {trouble.label}
                  </a>
                ) : (
                  trouble.label
                )}
              </span>
            )}
            {/* One-tap Save Checkpoint pill when editing directly in Obsidian Rendered mode */}
            {isDirty && !showEditor && !isHistorical && (
              <button
                type="button"
                onClick={handleSaveCheckpoint}
                disabled={saving}
                className="mono text-[11px] px-1.5 py-0.5 border border-[var(--fg)] bg-[var(--fg)] text-[var(--bg)] rounded-[2px] shrink-0 cursor-pointer"
                title={`Save a version (${MOD}S)`}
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
                  {markdownEditMode ? <BookOpen size={12} /> : <Pencil size={12} className={isEditPending ? "animate-pulse" : ""} />}
                  {isDesktop && <span>{markdownEditMode ? "Reading" : !isEditPending ? "Edit" : isSynced ? "Loading…" : "Connecting…"}</span>}
                </button>
              )}

              <button
                type="button"
                data-active={annotateMode}
                onClick={() => {
                  showArtifact();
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
            Viewing snapshot <strong>v{past.version}</strong> (read-only)
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => showChanges(Math.max(0, past.version - 1), past.version)}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
            >
              Show changes
            </button>
            <button
              type="button"
              onClick={() => void restoreVersion(past.version)}
              className="sp-btn sp-btn-solid !py-1 !px-2 !text-[11px]"
            >
              Restore v{past.version}
            </button>
            <button
              type="button"
              onClick={() => void showVersion(undefined)}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
            >
              Latest
            </button>
          </div>
        </div>
      )}

      {/* Main Edge-to-Edge Workspace (ZERO outer padding; persistent CollabEditor across Split/Source!) */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        <div className="relative flex-1 min-w-0 h-full flex overflow-hidden">
          {diffRange && (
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
              onViewSnapshot={(v) => void showVersion(v === artifact.latestVersion ? undefined : v)}
              onRestoreVersion={restoreVersion}
              onClose={() => setDiffRange(null)}
              resolveUrl={resolveUrl}
            />
            </React.Suspense>
          )}

          {showEditor && (
            <div
              data-noprint={viewMode === "split" || undefined}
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
                  artifactId={artifact.id}
                  filePaths={filePaths}
                  activeFile={activeFile}
                  theme={theme}
                  readOnlyContent={isHistorical || !isSynced ? (files[activeFile] ?? "") : undefined}
                  awareness={collab.awareness}
                  onSelectFile={(path) => {
                    carryOver();
                    setSelectedFile(path);
                  }}
                  getYText={collab.getYText}
                  onAddFile={collab.addFile}
                  onDeleteFile={collab.deleteFile}
                  onSaveCheckpoint={handleSaveCheckpoint}
                  onInsertFiles={isMarkdown || isMarkdownDeck ? insertFiles : undefined}
                  onScrollTop={handleReadingScroll}
                  onLocationChange={({ line }) =>
                    collab.sendPresence({
                      activeLine: line,
                      status: `Editing ${activeFile} · L${line}`,
                    })
                  }
                  jumpTo={jumpTo}
                  onJumped={onJumped}
                  initialAnchor={isDocumentSource ? reading.anchor : null}
                  onRegisterAnchorCapture={
                    isDocumentSource && viewMode === "source" ? reading.registerCapture : undefined
                  }
                  isAlone={viewMode === "source"}
                  saving={saving}
                  dirty={isDirty}
                />
              </React.Suspense>
            </div>
          )}

          {/* Pages and diagrams stay loaded behind the other views, or they would start over each time. */}
          {(showStage || isWebPage || isDiagram) && (
            <div
              key={artifact.id}
              className={
                showStage
                  ? `h-full min-w-0 overflow-hidden print:w-full ${viewMode === "split" ? "w-1/2" : "w-full"}`
                  : "absolute inset-0 invisible"
              }
            >
              <React.Suspense fallback={null}>{renderPrimaryStage()}</React.Suspense>
            </div>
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
            <aside
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:w-[340px] h-full border-l border-[var(--border)] bg-[var(--bg)]"
            >
              {renderInspector()}
            </aside>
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
                  }
                }}
                placeholder={`Write a quick note on this pin… (${MOD}↵ to post)`}
                className="sp-textarea text-[16px] md:text-[12.5px] flex-1"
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
          onMouseDown={keepKeyboard}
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
              showArtifact();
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
                            if (actor.activeLine) setJumpTo({ line: actor.activeLine });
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
                  maxLength={60}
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
          onSaved={async (saved) => {
            void workspace.refresh();
            await refresh();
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
                  reading.jump(h.slug);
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
