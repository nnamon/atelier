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
  FileArchive,
  FileCode2,
  GitCompare,
  Image as ImageIcon,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api.js";
import { colorForAuthor } from "../lib/actor.js";
import { copyText } from "../lib/clipboard.js";
import { commentDraft, useDraft } from "../lib/drafts.js";
import { markdownReference } from "../lib/fileDrop.js";
import { formatBytes, KIND_LABEL, MOD, relativeTime } from "../lib/format.js";
import { Link, projectPath, studioPath } from "../lib/nav.js";
import { toast } from "./ui.js";
import { HistoryList } from "./studio/HistoryList.js";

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
  const [newComment, setNewComment] = useDraft(commentDraft(artifact.id), "");
  const [replyDrafts, setReplyDrafts] = useDraft<Record<string, string>>(`replies:${artifact.id}`, {});
  const [openReplyId, setOpenReplyId] = useDraft<string | null>(`reply:${artifact.id}`, null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dispatchSummary, setDispatchSummary] = useDraft(`note:${artifact.id}`, "");
  const [busy, setBusy] = useState(false);

  const [kvKey, setKvKey] = useState("");
  const [kvVal, setKvVal] = useState("");

  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const threadRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const flash = (msg: string, kind: "info" | "error" = "info") => toast(msg, { error: kind === "error" });
  const copy = async (text: string) => {
    const ok = await copyText(text);
    flash(ok ? `Copied ${text}` : "Your browser blocked the clipboard", ok ? "info" : "error");
  };
  const isMarkdownLike = /\.(md|markdown)$/i.test(artifact.entryFile);

  // Auto-focus comment textarea whenever a new canvas/text pin is captured
  useEffect(() => {
    if (pendingAnchor && activeTab === "comments") {
      composerRef.current?.focus();
    }
  }, [pendingAnchor, activeTab]);

  // Scroll selected annotation thread into view when a canvas pin is clicked
  useEffect(() => {
    if (!activeAnnotationId || activeTab !== "comments") return;
    // A linked thread may already be resolved; show it rather than an empty list.
    if (annotationsRef.current.find((a) => a.id === activeAnnotationId)?.status === "resolved") {
      setFilter((f) => (f === "open" ? "all" : f));
    }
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
        flash("Sent to your agent");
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
      setReplyDrafts(({ [annotationId]: _posted, ...others }) => others);
      setOpenReplyId(null);
      if ((res.notifiedWatchers ?? 0) > 0) {
        flash("Sent to your agent");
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
      flash(copied ? "Copied. Paste it to any agent" : "Your browser blocked the clipboard", copied ? "info" : "error");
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
        flash("Sent to your agent");
      } else if (res.bridge.delivered) {
        flash("Sent to your agent");
      } else {
        flash("Saved. No agent is listening, so use Copy as prompt or ask one to check");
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
      {/* Content-sized tabs, so labels never truncate */}
      <div className="h-10 px-1.5 border-b border-[var(--border)] flex items-center justify-between gap-1 shrink-0">
        <div className="flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto">
          {(
            [
              ["comments", openCount ? `Comments ${openCount}` : "Comments"],
              ["history", "History"],
              ["assets", "Files"],
              ["kv", "Data"],
              ["export", "Details"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              className={`px-2 py-1.5 text-[11.5px] font-semibold inline-flex items-center justify-center rounded-[2px] cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === id
                  ? "bg-[var(--bg-subtle)] text-[var(--fg)]"
                  : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
              }`}
            >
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
        <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center justify-between text-[11px] shrink-0">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--live)]" />
            {agentActive.label}
          </span>
          <span className="mono text-[11px] text-[var(--fg-muted)] truncate max-w-[160px]">
            {agentActive.status ?? "active"}
          </span>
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
              <div className="flex items-start justify-between gap-2 px-2 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border)] text-[11px]">
                <div className="min-w-0">
                  <div className="mono text-[11px] uppercase text-[var(--live)] font-semibold">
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
                  ? `Comment on this spot (${MOD}↵ to post)`
                  : `Add a comment (${MOD}↵ to post)`
              }
              className="sp-textarea resize-none text-[16px] md:text-[12px]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !newComment.trim()}
                className="sp-btn sp-btn-solid !py-1.5 !px-3"
              >
                Comment
              </button>
            </div>
          </form>

          {/* Threaded Comments List */}
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {visibleAnnotations.length === 0 ? (
              <div className="p-6 text-center text-[11.5px] text-[var(--fg-muted)]">
                {filter === "resolved" ? (
                  "No resolved comments."
                ) : (
                  <>
                    No {filter === "open" ? "open " : ""}comments. Use <strong>Annotate</strong> to point at
                    something, or select text and comment on it.
                  </>
                )}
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
                        className="w-5 h-5 rounded-full mono text-[11px] font-bold flex items-center justify-center shrink-0 cursor-pointer"
                        title={`Pinned by ${ann.authorLabel} — click to locate`}
                      >
                        {pinNum ?? "·"}
                      </button>
                      <span className="text-[11px] font-semibold truncate">
                        {ann.authorLabel}
                      </span>
                      <span className="mono text-[11px] text-[var(--fg-muted)] shrink-0">
                        {relativeTime(ann.createdAt)}
                      </span>
                      {ann.status === "resolved" && (
                        <span className="mono text-[11px] uppercase px-1 py-0.5 border border-[var(--border)] text-[var(--live)] ml-auto">
                          resolved
                        </span>
                      )}
                      {ann.status === "open" && ann.anchor.slideIndex !== undefined && (
                        <span className="mono text-[11px] text-[var(--fg-muted)] ml-auto">
                          S{ann.anchor.slideIndex + 1}
                        </span>
                      )}
                      {ann.status === "open" &&
                        ann.anchor.slideIndex === undefined &&
                        ann.anchor.selector && (
                          <span className="mono text-[11px] text-[var(--fg-muted)] truncate max-w-[90px] ml-auto">
                            {ann.anchor.selector}
                          </span>
                        )}
                    </div>

                    {ann.anchor.quote && (
                      <button
                        type="button"
                        onClick={() => onFocusAnnotation(ann)}
                        className="text-left border-l-2 border-[var(--border)] pl-2 mono text-[11px] text-[var(--fg-muted)] line-clamp-2 hover:text-[var(--fg)] cursor-pointer"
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
                                <span className="font-semibold text-[11px]">{rep.authorLabel}</span>
                                <span className="mono text-[11px] text-[var(--fg-muted)] shrink-0">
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
                          className="ml-auto mono text-[11px] font-semibold text-[var(--danger)] cursor-pointer"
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
            <div className="flex items-center justify-between text-[11.5px] text-[var(--fg-muted)]">
              <span className="inline-flex items-center gap-1.5 truncate">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    listeningAgents.length > 0 ? "bg-[var(--live)]" : "bg-[var(--border)]"
                  }`}
                />
                {listeningAgents.length > 0
                  ? `Listening: ${listeningAgents.map((a) => a.label).join(", ")}`
                  : "No agent listening. Comments wait for the next one."}
              </span>
            </div>
            <input
              value={dispatchSummary}
              onChange={(e) => setDispatchSummary(e.target.value)}
              placeholder="Note for your agent (optional)"
              className="sp-input !py-1.5 text-[16px] md:text-[11.5px]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleInformAgent}
              className="sp-btn sp-btn-solid w-full !py-2"
            >
              <Send size={12} />
              Send to agent
            </button>
            <button
              type="button"
              onClick={handleCopyPrompt}
              className="sp-btn sp-btn-ghost w-full !py-1.5"
            >
              <Copy size={12} />
              Copy as prompt
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: REVISIONS & QUIP-STYLE REDLINE DIFF */}
      {activeTab === "history" && (
        <div className="flex-1 overflow-y-auto flex flex-col divide-y divide-[var(--border)]">
          {activeDiffRange && diff && (
            <div className="px-3 py-2.5 bg-[var(--bg-subtle)] flex items-center gap-2 text-[12px]">
              <GitCompare size={13} />
              <span className="font-semibold">
                {activeDiffRange.from === 0 ? "First version" : `v${activeDiffRange.from} → v${activeDiffRange.to}`}
              </span>
              <span className="mono text-[11.5px]">
                <span style={{ color: "var(--diff-add-border)" }}>+{diff.diff.additions}</span>{" "}
                <span style={{ color: "var(--diff-del-border)" }}>−{diff.diff.deletions}</span>
              </span>
              <button type="button" onClick={() => onCloseDiff?.()} className="sp-btn sp-btn-ghost ml-auto">
                Close
              </button>
            </div>
          )}
          <HistoryList
            artifact={artifact}
            presence={presence}
            activeDiffRange={activeDiffRange}
            viewingVersion={viewingVersion}
            onCompareVersions={(from, to) => onCompareVersions?.(from, to)}
            onSelectVersion={onSelectVersion}
            onRestoreVersion={onRestoreVersion}
          />
        </div>
      )}

      {/* TAB 3: BINARY ASSETS */}
      {activeTab === "assets" && (
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
          <label className="border border-dashed border-[var(--border)] hover:border-[var(--fg)] p-4 text-center cursor-pointer flex flex-col items-center gap-1.5">
            <Upload size={16} className="text-[var(--fg-muted)]" />
            <span className="text-[12.5px] font-semibold">Upload files for this artifact</span>
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleAssetUpload(e.target.files)}
            />
          </label>

          {artifact.assets.length === 0 ? (
            <div className="text-[11.5px] text-[var(--fg-muted)] text-center py-4">
              No files yet. Images, audio, 3D models, and data all work.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border)]">
              {artifact.assets.map((asset) => (
                <div key={asset.id} className="p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="mono text-[11px] font-semibold truncate">{asset.filename}</div>
                    <div className="mono text-[11px] text-[var(--fg-muted)]">
                      {formatBytes(asset.byteSize)} · {asset.mimeType}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void copy(
                          isMarkdownLike
                            ? markdownReference(asset.filename, asset.mimeType)
                            : `atelier.assets.url("${asset.filename}")`
                        )
                      }
                      className="sp-btn sp-btn-ghost !p-1.5"
                      title="Copy reference"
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

          {artifact.project && (
            <section aria-label="Shared project files" className="mt-2">
              <div className="flex items-baseline justify-between mb-1.5">
                <h3 className="sp-label m-0">Shared with the project</h3>
                <Link to={projectPath(artifact.project)} className="text-[11.5px] text-[var(--fg-muted)] no-underline hover:underline">
                  Manage
                </Link>
              </div>
              {artifact.projectFiles.length === 0 ? (
                <p className="m-0 text-[12px] text-[var(--fg-muted)]">
                  Upload files on the project page to use them from every artifact in it.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border)]">
                  {artifact.projectFiles.map((f) => (
                    <div key={f.id} className="p-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold truncate">{f.path}</div>
                        <div className="text-[11.5px] text-[var(--fg-muted)]">{formatBytes(f.byteSize)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void copy(
                            isMarkdownLike ? markdownReference(`@project/${f.path}`, f.mimeType) : `@project/${f.path}`
                          )
                        }
                        className="sp-btn sp-btn-ghost !p-1.5"
                        aria-label={`Copy reference to ${f.path}`}
                        title="Copy reference"
                      >
                        <Copy size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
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
              Save entry
            </button>
          </form>

          {kv.length === 0 ? (
            <div className="text-[11.5px] text-[var(--fg-muted)] text-center py-4">
              Nothing stored. Apps save state here with <code className="mono">window.atelier.storage</code>.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border)]">
              {kv.map((entry) => (
                <div key={entry.key} className="p-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="mono text-[11px] font-semibold">{entry.key}</div>
                    <pre className="mono text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap break-all mt-0.5">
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
          <dl className="m-0 mb-2 text-[12.5px]">
            {(
              [
                ["Type", KIND_LABEL[artifact.kind]],
                [
                  "Project",
                  artifact.project ? (
                    <Link to={projectPath(artifact.project)} className="text-inherit underline underline-offset-2">
                      {artifact.project}
                    </Link>
                  ) : (
                    "None"
                  ),
                ],
                ["Link name", artifact.slug],
                ["Created", new Date(artifact.createdAt).toLocaleString()],
                ["Updated", new Date(artifact.updatedAt).toLocaleString()],
                ...(artifact.tags.length > 0 ? [["Tags", artifact.tags.join(", ")] as const] : []),
              ] as Array<readonly [string, React.ReactNode]>
            ).map(([label, value]) => (
              <div key={label} className="flex gap-3 py-1">
                <dt className="w-20 shrink-0 text-[var(--fg-muted)]">{label}</dt>
                <dd className="m-0 min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
          {artifact.backlinks.length > 0 && (
            <section aria-label="Linked from" className="mb-3">
              <h3 className="sp-label m-0 mb-1">Linked from</h3>
              {artifact.backlinks.map((b) => (
                <Link
                  key={b.slug}
                  to={studioPath(b.slug)}
                  className="block py-1 text-[12.5px] text-inherit no-underline hover:underline truncate"
                >
                  {b.title}
                </Link>
              ))}
            </section>
          )}
          <h3 className="sp-label m-0">Export</h3>
          <a
            href={`/api/artifacts/${encodeURIComponent(artifact.id)}/export/html`}
            className="sp-btn sp-btn-ghost w-full !justify-start !py-2.5"
          >
            <FileCode2 size={13} />
            Standalone HTML
          </a>
          <a
            href={`/api/artifacts/${encodeURIComponent(artifact.id)}/export/zip`}
            className="sp-btn sp-btn-ghost w-full !justify-start !py-2.5"
          >
            <FileArchive size={13} />
            Source and files (.zip)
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
              PNG snapshot
            </button>
          )}
          {appVersion && (
            <div className="mt-auto pt-4 border-t border-[var(--border-subtle)] flex items-center justify-between mono text-[11px] text-[var(--fg-muted)]">
              <span>Navuln Atelier</span>
              <span>v{appVersion}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
