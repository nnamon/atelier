import React, { useEffect, useRef, useState } from "react";
import type {
  AnnotationAnchor,
  AnnotationThread,
  ArtifactDetail,
  KvEntry,
  PresenceActor,
  TreeDiff,
} from "@atelier/shared";
import {
  Check,
  Copy,
  Database,
  Download,
  Eye,
  FileArchive,
  FileCode2,
  GitCompare,
  History,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  RotateCcw,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api.js";
import { colorForAuthor } from "../lib/actor.js";
import { copyText } from "../lib/clipboard.js";

export type InspectorTab = "comments" | "history" | "assets" | "kv" | "export";

interface InspectorPanelProps {
  artifact: ArtifactDetail;
  annotations: AnnotationThread[];
  pinNumbers: Map<string, number>;
  diff: { fromVersion: number; toVersion: number; diff: TreeDiff } | null;
  kv: KvEntry[];
  presence: PresenceActor[];
  localActorLabel?: string;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  pendingAnchor: AnnotationAnchor | null;
  onClearPendingAnchor: () => void;
  activeAnnotationId: string | null;
  onFocusAnnotation: (ann: AnnotationThread) => void;
  onRefresh: () => void;
  onRestoreVersion: (version: number) => void;
  onSelectVersion: (version: number | undefined) => void;
  onCompareVersions?: (fromVersion: number, toVersion: number) => void;
  activeDiffRange?: { from: number; to: number } | null;
  onCloseDiff?: () => void;
  viewingVersion?: number;
  appVersion?: string;
  onCapturePng?: () => Promise<void>;
  onPinnedCommentPosted?: (notifiedWatchers: number) => void;
  onClose?: () => void;
}

function relativeTime(iso: string): string {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(iso).toLocaleDateString();
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  artifact,
  annotations,
  pinNumbers,
  diff,
  kv,
  presence,
  localActorLabel = "You",
  activeTab,
  onTabChange,
  pendingAnchor,
  onClearPendingAnchor,
  activeAnnotationId,
  onFocusAnnotation,
  onRefresh,
  onRestoreVersion,
  onSelectVersion,
  onCompareVersions,
  activeDiffRange,
  onCloseDiff,
  viewingVersion,
  appVersion,
  onCapturePng,
  onPinnedCommentPosted,
  onClose,
}) => {
  const [filter, setFilter] = useState<"open" | "resolved" | "all">("open");
  const [newComment, setNewComment] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openReplyId, setOpenReplyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dispatchSummary, setDispatchSummary] = useState("");
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const [busy, setBusy] = useState(false);

  const [kvKey, setKvKey] = useState("");
  const [kvVal, setKvVal] = useState("");

  const composerRef = useRef<HTMLTextAreaElement>(null);
  const threadRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const flash = (msg: string, kind: "info" | "error" = "info") => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 2800);
  };

  // Auto-focus comment textarea whenever a new canvas/text pin is captured
  useEffect(() => {
    if (pendingAnchor && activeTab === "comments") {
      composerRef.current?.focus();
    }
  }, [pendingAnchor, activeTab]);

  // Scroll selected annotation thread into view when a canvas pin is clicked
  useEffect(() => {
    if (!activeAnnotationId || activeTab !== "comments") return;
    const node = threadRefs.current.get(activeAnnotationId);
    node?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [activeAnnotationId, activeTab]);

  const openCount = annotations.filter((a) => a.status === "open").length;
  const listeningAgents = presence.filter(
    (p) => p.actorType === "agent" && p.actorId.startsWith("watcher:")
  );
  const visibleAnnotations = annotations.filter((a) =>
    filter === "all" ? true : a.status === filter
  );

  const submitComment = async () => {
    if (!newComment.trim() || busy) return;
    const wasPinned = pendingAnchor !== null;
    setBusy(true);
    try {
      const res = await api.createAnnotation(artifact.id, {
        anchor: pendingAnchor ?? { type: "general" },
        body: newComment.trim(),
        authorLabel: localActorLabel,
      });
      setNewComment("");
      onClearPendingAnchor();
      if (filter === "resolved") setFilter("open");
      if (wasPinned && onPinnedCommentPosted) {
        onRefresh();
        onPinnedCommentPosted(res.notifiedWatchers ?? 0);
        return;
      }
      if ((res.notifiedWatchers ?? 0) > 0) {
        flash(`Notified ${res.notifiedWatchers} listening agent${res.notifiedWatchers === 1 ? "" : "s"}`);
      }
      onRefresh();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Failed to post comment", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleReply = async (annotationId: string, e: React.FormEvent) => {
    e.preventDefault();
    const text = (replyDrafts[annotationId] ?? "").trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const res = await api.replyAnnotation(annotationId, text, localActorLabel);
      setReplyDrafts((prev) => ({ ...prev, [annotationId]: "" }));
      setOpenReplyId(null);
      if ((res.notifiedWatchers ?? 0) > 0) {
        flash(`Notified ${res.notifiedWatchers} listening agent${res.notifiedWatchers === 1 ? "" : "s"}`);
      }
      onRefresh();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Failed to post reply", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleResolve = async (ann: AnnotationThread) => {
    try {
      await api.resolveAnnotation(ann.id, ann.status === "open", undefined, localActorLabel);
      onRefresh();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Failed to update status", "error");
    }
  };

  const handleCopyPrompt = async () => {
    try {
      const { prompt } = await api.getFeedbackPrompt(artifact.id, dispatchSummary || undefined);
      const copied = await copyText(prompt);
      flash(copied ? "Copied structured feedback prompt" : "Clipboard blocked by browser", copied ? "info" : "error");
    } catch (err) {
      flash(err instanceof Error ? err.message : "Failed to format prompt", "error");
    }
  };

  const handleInformAgent = async () => {
    setBusy(true);
    try {
      const res = await api.dispatchFeedback(artifact.id, {
        summary: dispatchSummary || undefined,
        includeDiff: true,
      });
      setDispatchSummary("");
      const watchers = res.notifiedWatchers ?? 0;
      if (watchers > 0) {
        flash(`Informed ${watchers} listening agent${watchers === 1 ? "" : "s"}`);
      } else if (res.bridge.delivered) {
        flash("Informed agent via bridge");
      } else {
        flash("Saved for agent (no active watcher — Copy Prompt or ask agent to watch)");
      }
      onRefresh();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Failed to inform agent", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleAssetUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        await api.uploadAsset(artifact.id, file);
      }
      flash(`Uploaded ${files.length} asset${files.length > 1 ? "s" : ""}`);
      onRefresh();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Upload failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleAddKv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kvKey.trim()) return;
    let parsed: unknown = kvVal;
    try {
      parsed = JSON.parse(kvVal);
    } catch {
      parsed = kvVal;
    }
    try {
      await api.setKv(artifact.id, kvKey.trim(), parsed);
      setKvKey("");
      setKvVal("");
      onRefresh();
    } catch (err) {
      flash(err instanceof Error ? err.message : "Failed to save KV entry", "error");
    }
  };

  const agentActive = presence.find((p) => p.actorType === "agent");

  return (
    <div className="w-full h-full flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden">
      {/* Compact 5-tab bar (content-sized so History/Export never truncate to Hist.../Exp...) */}
      <div className="h-10 px-1.5 border-b border-[var(--border)] flex items-center justify-between gap-1 shrink-0">
        <div className="flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto">
          {(
            [
              ["comments", openCount ? `Notes (${openCount})` : "Notes", MessageSquare],
              ["history", "History", History],
              ["assets", "Assets", Paperclip],
              ["kv", "KV", Database],
              ["export", "Export", Download],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              className={`px-1.5 py-1.5 text-[10.5px] font-semibold inline-flex items-center justify-center gap-1 rounded-[2px] cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === id
                  ? "bg-[var(--bg-subtle)] text-[var(--fg)]"
                  : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
              }`}
            >
              <Icon size={11} className="shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="min-w-[32px] min-h-[32px] flex items-center justify-center text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer shrink-0"
            aria-label="Close panel"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {agentActive && (
        <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center justify-between text-[10.5px] shrink-0">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--live)]" />
            {agentActive.label}
          </span>
          <span className="mono text-[10px] text-[var(--fg-muted)] truncate max-w-[160px]">
            {agentActive.status ?? "active"}
          </span>
        </div>
      )}

      {toast && (
        <div
          className={`px-3 py-1.5 border-b border-[var(--border)] mono text-[10.5px] shrink-0 ${
            toast.kind === "error"
              ? "bg-[var(--danger)] text-white"
              : "bg-[var(--accent)] text-[var(--accent-fg)]"
          }`}
        >
          {toast.msg}
        </div>
      )}

      {/* TAB 1: THREADED COMMENTS & PINNED ANNOTATIONS */}
      {activeTab === "comments" && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
            <div className="sp-seg">
              {(["open", "resolved", "all"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  data-active={filter === f}
                  onClick={() => setFilter(f)}
                  className="capitalize"
                >
                  {f}
                </button>
              ))}
            </div>
            {diff && (diff.diff.additions > 0 || diff.diff.deletions > 0) && (
              <button
                type="button"
                onClick={() => onTabChange("history")}
                className="mono text-[10.5px] text-[var(--live)] hover:underline cursor-pointer"
              >
                +{diff.diff.additions} -{diff.diff.deletions} edits
              </button>
            )}
          </div>

          {/* Comment composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitComment();
            }}
            className="p-3 border-b border-[var(--border)] bg-[var(--bg)] flex flex-col gap-2 shrink-0"
          >
            {pendingAnchor && (
              <div className="flex items-start justify-between gap-2 px-2 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border)] text-[10.5px]">
                <div className="min-w-0">
                  <div className="mono text-[9.5px] uppercase text-[var(--live)] font-semibold">
                    Pinned · {pendingAnchor.type}
                    {pendingAnchor.selector ? ` · ${pendingAnchor.selector}` : ""}
                    {pendingAnchor.slideIndex !== undefined
                      ? ` · slide ${pendingAnchor.slideIndex + 1}`
                      : ""}
                  </div>
                  {pendingAnchor.quote && (
                    <div className="text-[var(--fg-muted)] truncate mt-0.5">
                      “{pendingAnchor.quote}”
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onClearPendingAnchor}
                  className="text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>
            )}

            <textarea
              ref={composerRef}
              rows={2}
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  submitComment();
                }
              }}
              placeholder={
                pendingAnchor
                  ? "Comment on this pin for the agent… (⌘↵ to post)"
                  : "Leave a comment outside editing… (⌘↵ to post)"
              }
              className="sp-textarea resize-none text-[16px] md:text-[12px]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !newComment.trim()}
                className="sp-btn sp-btn-solid !py-1.5 !px-3"
              >
                {pendingAnchor ? "Post Pinned Comment" : "Add Comment"}
              </button>
            </div>
          </form>

          {/* Threaded Comments List */}
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {visibleAnnotations.length === 0 ? (
              <div className="p-6 text-center text-[11.5px] text-[var(--fg-muted)]">
                No {filter === "all" ? "" : filter} comments yet. Toggle <strong>Annotate</strong>{" "}
                to pin any element, slide, or text—or post above.
              </div>
            ) : (
              visibleAnnotations.map((ann) => {
                const isSelected = ann.id === activeAnnotationId;
                const pinNum = pinNumbers.get(ann.id);
                const pinColor = colorForAuthor(ann.authorLabel, ann.authorType, presence);
                const confirming = confirmDeleteId === ann.id;
                return (
                  <div
                    key={ann.id}
                    ref={(el) => {
                      if (el) threadRefs.current.set(ann.id, el);
                      else threadRefs.current.delete(ann.id);
                    }}
                    className={`p-3 flex flex-col gap-2 ${
                      isSelected ? "bg-[var(--bg-subtle)]" : ""
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onFocusAnnotation(ann)}
                        style={{ backgroundColor: pinColor, color: "#FFFFFF" }}
                        className="w-5 h-5 rounded-full mono text-[9.5px] font-bold flex items-center justify-center shrink-0 cursor-pointer"
                        title={`Pinned by ${ann.authorLabel} — click to locate`}
                      >
                        {pinNum ?? "·"}
                      </button>
                      <span className="text-[11px] font-semibold truncate">
                        {ann.authorLabel}
                      </span>
                      <span className="mono text-[9.5px] text-[var(--fg-muted)]">
                        {relativeTime(ann.createdAt)}
                      </span>
                      {ann.status === "resolved" && (
                        <span className="mono text-[9px] uppercase px-1 py-0.5 border border-[var(--border)] text-[var(--live)] ml-auto">
                          resolved
                        </span>
                      )}
                      {ann.status === "open" && ann.anchor.slideIndex !== undefined && (
                        <span className="mono text-[9.5px] text-[var(--fg-muted)] ml-auto">
                          S{ann.anchor.slideIndex + 1}
                        </span>
                      )}
                      {ann.status === "open" &&
                        ann.anchor.slideIndex === undefined &&
                        ann.anchor.selector && (
                          <span className="mono text-[9.5px] text-[var(--fg-muted)] truncate max-w-[90px] ml-auto">
                            {ann.anchor.selector}
                          </span>
                        )}
                    </div>

                    {ann.anchor.quote && (
                      <button
                        type="button"
                        onClick={() => onFocusAnnotation(ann)}
                        className="text-left border-l-2 border-[var(--border)] pl-2 mono text-[10px] text-[var(--fg-muted)] line-clamp-2 hover:text-[var(--fg)] cursor-pointer"
                      >
                        “{ann.anchor.quote}”
                      </button>
                    )}

                    <div className="text-[12px] leading-relaxed whitespace-pre-wrap">
                      {ann.body}
                    </div>

                    {ann.replies.length > 0 && (
                      <div className="pl-3 border-l border-[var(--border)] flex flex-col gap-2 mt-1">
                        {ann.replies.map((rep) => {
                          const repColor = colorForAuthor(rep.authorLabel, rep.authorType, presence);
                          return (
                            <div key={rep.id} className="text-[11.5px]">
                              <div className="flex items-center gap-1.5 mb-0.5">
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: repColor }}
                                />
                                <span className="font-semibold text-[10.5px]">{rep.authorLabel}</span>
                                <span className="mono text-[9px] text-[var(--fg-muted)]">
                                  {relativeTime(rep.createdAt)}
                                </span>
                              </div>
                              <div className="text-[var(--fg-muted)] whitespace-pre-wrap">
                                {rep.body}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenReplyId(openReplyId === ann.id ? null : ann.id)
                        }
                        className="py-1 text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                      >
                        Reply
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleResolve(ann)}
                        className="py-1 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--live)] cursor-pointer"
                      >
                        <Check size={12} />
                        {ann.status === "open" ? "Resolve" : "Reopen"}
                      </button>
                      {confirming ? (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteAnnotation(ann.id);
                              setConfirmDeleteId(null);
                              onRefresh();
                            } catch (err) {
                              flash(err instanceof Error ? err.message : "Delete failed", "error");
                            }
                          }}
                          className="ml-auto mono text-[10px] font-semibold text-[var(--danger)] cursor-pointer"
                        >
                          Delete?
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(ann.id)}
                          className="ml-auto p-1 text-[var(--fg-muted)] hover:text-[var(--danger)] cursor-pointer"
                          title="Delete thread"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>

                    {openReplyId === ann.id && (
                      <form
                        onSubmit={(e) => handleReply(ann.id, e)}
                        className="flex gap-1.5 pt-1"
                      >
                        <input
                          autoFocus
                          value={replyDrafts[ann.id] ?? ""}
                          onChange={(e) =>
                            setReplyDrafts((p) => ({ ...p, [ann.id]: e.target.value }))
                          }
                          placeholder="Write a reply…"
                          className="sp-input !py-1.5 text-[16px] md:text-[11.5px]"
                        />
                        <button type="submit" className="sp-btn sp-btn-solid !px-2.5">
                          Send
                        </button>
                      </form>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="p-3 border-t border-[var(--border)] bg-[var(--bg)] flex flex-col gap-2 shrink-0">
            <div className="flex items-center justify-between text-[10px] mono text-[var(--fg-muted)]">
              <span className="inline-flex items-center gap-1.5 truncate">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    listeningAgents.length > 0 ? "bg-[var(--live)]" : "bg-[var(--border)]"
                  }`}
                />
                {listeningAgents.length > 0
                  ? `Agent listening (${listeningAgents.map((a) => a.label).join(", ")})`
                  : "No agent watching · comments still queue"}
              </span>
            </div>
            <input
              value={dispatchSummary}
              onChange={(e) => setDispatchSummary(e.target.value)}
              placeholder="Optional summary note for agent…"
              className="sp-input !py-1.5 text-[16px] md:text-[11.5px]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleInformAgent}
              className="sp-btn sp-btn-solid w-full !py-2"
            >
              <Send size={12} />
              Inform Agent
            </button>
            <button
              type="button"
              onClick={handleCopyPrompt}
              className="sp-btn sp-btn-ghost w-full !py-1.5"
            >
              <Copy size={12} />
              Copy as Prompt
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: REVISIONS & QUIP-STYLE REDLINE DIFF */}
      {activeTab === "history" && (
        <div className="flex-1 overflow-y-auto flex flex-col divide-y divide-[var(--border)]">
          {/* Top Compare Summary Card */}
          {diff && (
            <div className="p-3 bg-[var(--bg-subtle)]/60 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                  <GitCompare size={12} />
                  {activeDiffRange
                    ? `Comparing v${activeDiffRange.from} → v${activeDiffRange.to}`
                    : `Latest change (v${diff.fromVersion} → v${diff.toVersion})`}
                </span>
                {diff.diff.files.length > 0 && (
                  <span className="mono text-[10.5px] font-semibold">
                    <span style={{ color: "var(--diff-add-border)" }}>+{diff.diff.additions}</span>{" "}
                    <span style={{ color: "var(--diff-del-border)" }}>−{diff.diff.deletions}</span>
                  </span>
                )}
              </div>

              {diff.diff.files.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {diff.diff.files.slice(0, 4).map((f) => (
                    <span
                      key={f.path}
                      className="mono text-[9.5px] px-1.5 py-0.5 border border-[var(--border)] bg-[var(--bg)] text-[var(--fg-muted)] max-w-full truncate"
                    >
                      {f.path}{" "}
                      <span style={{ color: "var(--diff-add-border)" }}>+{f.additions}</span>{" "}
                      <span style={{ color: "var(--diff-del-border)" }}>−{f.deletions}</span>
                    </span>
                  ))}
                  {diff.diff.files.length > 4 && (
                    <span className="mono text-[9.5px] px-1.5 py-0.5 text-[var(--fg-muted)]">
                      +{diff.diff.files.length - 4} more files
                    </span>
                  )}
                </div>
              )}

              <div className="flex items-center gap-1.5">
                {activeDiffRange ? (
                  <button
                    type="button"
                    onClick={() => onCloseDiff?.()}
                    className="sp-btn sp-btn-ghost w-full !py-1.5"
                  >
                    <X size={12} />
                    Exit Redline Diff
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      onCompareVersions?.(diff.fromVersion, diff.toVersion)
                    }
                    className="sp-btn sp-btn-solid w-full !py-1.5"
                  >
                    <GitCompare size={12} />
                    View Redline Diff (v{diff.fromVersion} → v{diff.toVersion})
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[var(--fg-muted)]">
                Revisions ({artifact.revisions.length})
              </span>
              <span className="mono text-[9.5px] text-[var(--fg-muted)]">
                Click any revision to see redlines
              </span>
            </div>
            {artifact.revisions.map((rev, idx) => {
              const prevRev = artifact.revisions[idx + 1];
              const compareFrom = prevRev ? prevRev.version : 0;
              const isDiffTarget =
                activeDiffRange?.to === rev.version && activeDiffRange?.from === compareFrom;
              const isViewingSnapshot =
                !activeDiffRange &&
                (viewingVersion === rev.version ||
                  (viewingVersion === undefined && rev.version === artifact.latestVersion));
              const authorColor = colorForAuthor(rev.authorLabel, rev.authorType, presence);
              return (
                <div
                  key={rev.id}
                  className={`p-2.5 border flex flex-col gap-1.5 transition-colors ${
                    isDiffTarget
                      ? "border-[var(--fg)] bg-[var(--bg-subtle)]"
                      : isViewingSnapshot
                        ? "border-[var(--fg)]/60 bg-[var(--bg-subtle)]/50"
                        : "border-[var(--border)] hover:border-[var(--fg-muted)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onCompareVersions?.(compareFrom, rev.version)}
                    className="w-full text-left flex items-center justify-between gap-2 cursor-pointer"
                    title={`View redline changes in v${rev.version} (v${compareFrom} → v${rev.version})`}
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: authorColor }}
                      />
                      <span className="mono text-[11px] font-semibold truncate">
                        v{rev.version} · {rev.authorLabel}
                      </span>
                    </span>
                    <span className="mono text-[9.5px] text-[var(--fg-muted)] shrink-0">
                      {rev.version === artifact.latestVersion ? "latest" : relativeTime(rev.createdAt)}
                    </span>
                  </button>

                  {rev.message && (
                    <div className="text-[11px] text-[var(--fg-muted)] leading-snug">
                      {rev.message}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="mono text-[9.5px] text-[var(--fg-muted)]">
                      {relativeTime(rev.createdAt)}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onCompareVersions?.(compareFrom, rev.version)}
                        className={`inline-flex items-center gap-1 mono text-[10px] cursor-pointer ${
                          isDiffTarget
                            ? "font-semibold text-[var(--fg)] underline"
                            : "text-[var(--fg)] hover:underline"
                        }`}
                        title={`Compare v${compareFrom} → v${rev.version}`}
                      >
                        <GitCompare size={10} />
                        Changes
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onSelectVersion(
                            rev.version === artifact.latestVersion ? undefined : rev.version
                          )
                        }
                        className="inline-flex items-center gap-1 mono text-[10px] text-[var(--fg-muted)] hover:text-[var(--fg)] hover:underline cursor-pointer"
                        title={`Preview clean snapshot of v${rev.version}`}
                      >
                        <Eye size={10} />
                        View
                      </button>
                      {rev.version !== artifact.latestVersion && (
                        <button
                          type="button"
                          onClick={() => onRestoreVersion(rev.version)}
                          className="inline-flex items-center gap-1 mono text-[10px] text-[var(--fg-muted)] hover:text-[var(--fg)] hover:underline cursor-pointer"
                        >
                          <RotateCcw size={10} /> Restore
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: BINARY ASSETS */}
      {activeTab === "assets" && (
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
          <label className="border border-dashed border-[var(--border)] hover:border-[var(--fg)] p-4 text-center cursor-pointer flex flex-col items-center gap-1.5">
            <Upload size={16} className="text-[var(--fg-muted)]" />
            <span className="text-[11.5px] font-semibold">Upload .glb, images, audio, JSON</span>
            <span className="mono text-[10px] text-[var(--fg-muted)]">
              Access via atelier.assets.url("file")
            </span>
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleAssetUpload(e.target.files)}
            />
          </label>

          {artifact.assets.length === 0 ? (
            <div className="text-[11.5px] text-[var(--fg-muted)] text-center py-4">
              No assets attached yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border)]">
              {artifact.assets.map((asset) => (
                <div key={asset.id} className="p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="mono text-[11px] font-semibold truncate">{asset.filename}</div>
                    <div className="mono text-[9.5px] text-[var(--fg-muted)]">
                      {(asset.byteSize / 1024).toFixed(1)} KB · {asset.mimeType}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await copyText(`atelier.assets.url("${asset.filename}")`);
                        flash(`Copied atelier.assets.url("${asset.filename}")`);
                      }}
                      className="sp-btn sp-btn-ghost !p-1.5"
                      title="Copy SDK snippet"
                    >
                      <Copy size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.deleteAsset(asset.id);
                          onRefresh();
                        } catch (err) {
                          flash(err instanceof Error ? err.message : "Delete failed", "error");
                        }
                      }}
                      className="sp-btn sp-btn-ghost !p-1.5 hover:!text-[var(--danger)]"
                      title="Delete asset"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: ARTIFACT-SCOPED KV */}
      {activeTab === "kv" && (
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
          <form onSubmit={handleAddKv} className="flex flex-col gap-1.5">
            <input
              value={kvKey}
              onChange={(e) => setKvKey(e.target.value)}
              placeholder="key (e.g. state)"
              className="sp-input !py-1.5 mono text-[16px] md:text-[11px]"
            />
            <input
              value={kvVal}
              onChange={(e) => setKvVal(e.target.value)}
              placeholder='JSON or string value (e.g. {"count":1})'
              className="sp-input !py-1.5 mono text-[16px] md:text-[11px]"
            />
            <button type="submit" className="sp-btn sp-btn-solid !py-1.5">
              Set KV Entry
            </button>
          </form>

          {kv.length === 0 ? (
            <div className="text-[11.5px] text-[var(--fg-muted)] text-center py-4">
              No KV entries stored yet. Artifacts persist state via{" "}
              <code className="mono">window.atelier.storage</code>.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border)]">
              {kv.map((entry) => (
                <div key={entry.key} className="p-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="mono text-[11px] font-semibold">{entry.key}</div>
                    <pre className="mono text-[10px] text-[var(--fg-muted)] whitespace-pre-wrap break-all mt-0.5">
                      {JSON.stringify(entry.value)}
                    </pre>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.deleteKv(artifact.id, entry.key);
                        onRefresh();
                      } catch (err) {
                        flash(err instanceof Error ? err.message : "Delete failed", "error");
                      }
                    }}
                    className="text-[var(--fg-muted)] hover:text-[var(--danger)] cursor-pointer"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: EXPORTS */}
      {activeTab === "export" && (
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2">
          <a
            href={`/api/artifacts/${encodeURIComponent(artifact.id)}/export/html`}
            className="sp-btn sp-btn-ghost w-full !justify-start !py-2.5"
          >
            <FileCode2 size={13} />
            Download Standalone HTML (.html)
          </a>
          <a
            href={`/api/artifacts/${encodeURIComponent(artifact.id)}/export/zip`}
            className="sp-btn sp-btn-ghost w-full !justify-start !py-2.5"
          >
            <FileArchive size={13} />
            Download Source + Assets (.zip)
          </a>
          {onCapturePng && (
            <button
              type="button"
              onClick={() =>
                onCapturePng()
                  .then(() => flash("Downloaded PNG snapshot"))
                  .catch((e) => flash(e instanceof Error ? e.message : "PNG capture failed", "error"))
              }
              className="sp-btn sp-btn-ghost w-full !justify-start !py-2.5"
            >
              <ImageIcon size={13} />
              Capture Canvas / SVG as PNG
            </button>
          )}
          {appVersion && (
            <div className="mt-auto pt-4 border-t border-[var(--border-subtle)] flex items-center justify-between mono text-[10px] text-[var(--fg-muted)]">
              <span>Navuln Atelier</span>
              <span>v{appVersion}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
