import React, { useEffect, useMemo, useState } from "react";
import type { ActivityItem, InboxThread } from "@atelier/shared";
import { Check } from "lucide-react";
import { colorForAuthor, getOrCreateSessionActor } from "../../lib/actor.js";
import { api } from "../../lib/api.js";
import { errorMessage, relativeTime } from "../../lib/format.js";
import { Link, studioPath } from "../../lib/nav.js";
import { useWorkspace } from "../../lib/workspace.js";
import { toast } from "../ui.js";

function describe(item: ActivityItem): string {
  const version = typeof item.payload?.version === "number" ? ` v${item.payload.version}` : "";
  switch (item.type) {
    case "artifact_created":
      return "created";
    case "revision_created":
      return `saved${version} of`;
    case "annotation_created":
      return "commented on";
    case "annotation_replied":
      return "replied on";
    case "annotation_resolved":
      return item.payload?.resolved === false ? "reopened a comment on" : "resolved a comment on";
    case "feedback_dispatched":
      return "sent feedback on";
    default:
      return "updated";
  }
}

export const ActivityFeed: React.FC<{ project?: string; limit: number }> = ({ project, limit }) => {
  const { revision } = useWorkspace();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  useEffect(() => {
    let live = true;
    api.listActivity({ project, limit }).then(
      (res) => live && setItems(res.items),
      () => live && setItems([])
    );
    return () => {
      live = false;
    };
  }, [project, limit, revision]);

  // An agent saving ten times in a row is one line, not ten.
  const rows = useMemo(() => {
    const out: Array<ActivityItem & { count: number }> = [];
    for (const item of items ?? []) {
      const prev = out[out.length - 1];
      if (prev && prev.type === item.type && prev.artifactId === item.artifactId && prev.authorLabel === item.authorLabel) {
        prev.count++;
      } else out.push({ ...item, count: 1 });
    }
    return out;
  }, [items]);

  if (items === null) return null;
  if (rows.length === 0) return <p className="m-0 text-[12.5px] text-[var(--fg-muted)]">Nothing has happened yet.</p>;
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-2.5">
      {rows.map((item) => (
        <li key={item.seq} className="flex gap-2.5 text-[12.5px] leading-snug">
          <span
            className="w-1.5 h-1.5 mt-[6px] rounded-full shrink-0"
            style={{ background: colorForAuthor(item.authorLabel, item.authorType) }}
          />
          <div className="min-w-0 flex-1">
            <span className="font-semibold">{item.authorLabel}</span>{" "}
            <span className="text-[var(--fg-muted)]">{describe(item)}</span>{" "}
            <Link to={studioPath(item.artifactSlug)} className="text-inherit font-medium no-underline hover:underline">
              {item.artifactTitle}
            </Link>
            <span className="text-[var(--fg-muted)]">{item.count > 1 ? ` ${item.count} times` : ""}</span>
          </div>
          <span className="text-[11.5px] leading-[1.5] text-[var(--fg-muted)] whitespace-nowrap">{relativeTime(item.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
};

const ThreadCard: React.FC<{ thread: InboxThread; onChanged: () => void }> = ({ thread, onChanged }) => {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const me = getOrCreateSessionActor().label;
  const last = thread.replies[thread.replies.length - 1];

  const act = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await action();
      if (done) toast(done);
      onChanged();
    } catch (err) {
      toast(errorMessage(err, "That didn't work"), { error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-3.5 flex flex-col gap-2">
      <Link
        to={`${studioPath(thread.artifactSlug)}?thread=${encodeURIComponent(thread.id)}`}
        className="block text-inherit no-underline group"
      >
        {thread.anchor.quote && (
          <div className="mb-1.5 pl-2 border-l-2 border-[var(--border)] text-[12px] text-[var(--fg-muted)] line-clamp-1">
            {thread.anchor.quote}
          </div>
        )}
        <div className="text-[13.5px] leading-relaxed whitespace-pre-wrap line-clamp-4 group-hover:underline underline-offset-2 decoration-[var(--border)]">
          {thread.body}
        </div>
        <div className="mt-1 text-[11.5px] text-[var(--fg-muted)]">
          {thread.authorLabel} · {relativeTime(thread.createdAt)}
        </div>
        {last && (
          <div className="mt-2 pl-3 border-l border-[var(--border)] text-[12.5px]">
            <span className="font-semibold">{last.authorLabel}</span>{" "}
            <span className="text-[var(--fg-muted)]">
              {relativeTime(last.createdAt)}
              {thread.replies.length > 1 ? ` · ${thread.replies.length} replies` : ""}
            </span>
            <div className="line-clamp-3 whitespace-pre-wrap">{last.body}</div>
          </div>
        )}
      </Link>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!reply.trim()) return;
          void act(async () => {
            await api.replyAnnotation(thread.id, reply.trim(), me);
            setReply("");
          }, "Reply sent");
        }}
        className="flex gap-1.5"
      >
        <input
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder="Reply"
          aria-label={`Reply to ${thread.authorLabel}`}
          className="sp-input !py-1.5"
        />
        {reply.trim() ? (
          <button type="submit" disabled={busy} className="sp-btn sp-btn-solid !px-3">
            Send
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(() => api.resolveAnnotation(thread.id, true, undefined, me), "Resolved")}
            className="sp-btn sp-btn-ghost"
          >
            <Check size={12} />
            Resolve
          </button>
        )}
      </form>
    </div>
  );
};

export const InboxView: React.FC = () => {
  const { revision, refresh } = useWorkspace();
  const [threads, setThreads] = useState<InboxThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setThreads((await api.listInbox()).threads);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Could not load comments"));
    }
  };
  useEffect(() => {
    void load();
  }, [revision]);

  const groups = useMemo(() => {
    const byArtifact = new Map<string, InboxThread[]>();
    for (const t of threads ?? []) {
      const group = byArtifact.get(t.artifactId);
      if (group) group.push(t);
      else byArtifact.set(t.artifactId, [t]);
    }
    return [...byArtifact.values()];
  }, [threads]);

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px] items-start">
      <section aria-label="Open comments" className="flex flex-col gap-5 min-w-0">
        {error && <p className="m-0 text-[13px] text-[var(--danger)]">{error}</p>}
        {threads?.length === 0 && (
          <p className="m-0 text-[13.5px] text-[var(--fg-muted)]">
            No open comments. Anything you or an agent leaves on an artifact shows up here until it's resolved.
          </p>
        )}
        {groups.map((group) => (
          <div key={group[0]!.artifactId} className="border border-[var(--border)]">
            <Link
              to={studioPath(group[0]!.artifactSlug)}
              className="block px-3.5 py-2.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[13px] font-semibold text-inherit no-underline hover:underline truncate"
            >
              {group[0]!.artifactTitle}
            </Link>
            <div className="divide-y divide-[var(--border-subtle)]">
              {group.map((t) => (
                <ThreadCard
                  key={t.id}
                  thread={t}
                  onChanged={() => {
                    void load();
                    void refresh();
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </section>
      <section aria-label="Activity" className="min-w-0">
        <h2 className="sp-label m-0 mb-3">Activity</h2>
        <ActivityFeed limit={80} />
      </section>
    </div>
  );
};
