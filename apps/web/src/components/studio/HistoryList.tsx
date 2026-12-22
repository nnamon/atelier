import React, { useMemo, useState } from "react";
import type { ArtifactDetail, PresenceActor, RevisionSummary } from "@atelier/shared";
import { colorForAuthor } from "../../lib/actor.js";
import { relativeTime } from "../../lib/format.js";
import { groupRevisions } from "../../lib/revisions.js";

interface HistoryListProps {
  artifact: ArtifactDetail;
  presence: PresenceActor[];
  activeDiffRange?: { from: number; to: number } | null;
  viewingVersion?: number;
  onCompareVersions: (from: number, to: number) => void;
  onSelectVersion: (version: number | undefined) => void;
  onRestoreVersion: (version: number) => void;
}

const actionClass = "cursor-pointer hover:text-[var(--fg)]";

/** One entry per working session; its individual autosaves sit behind "N saves". */
export const HistoryList: React.FC<HistoryListProps> = ({
  artifact,
  presence,
  activeDiffRange,
  viewingVersion,
  onCompareVersions,
  onSelectVersion,
  onRestoreVersion,
}) => {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const groups = useMemo(() => groupRevisions(artifact.revisions), [artifact.revisions]);

  const toggle = (id: string) => {
    const next = new Set(expanded);
    if (!next.delete(id)) next.add(id);
    setExpanded(next);
  };

  const renderActions = (rev: RevisionSummary) => {
    const isLatest = rev.version === artifact.latestVersion;
    const isOpen = !activeDiffRange && (viewingVersion ?? artifact.latestVersion) === rev.version;
    return (
      <span className="ml-auto flex gap-3 shrink-0">
        {!isOpen && (
          <button
            type="button"
            onClick={() => onSelectVersion(isLatest ? undefined : rev.version)}
            className={actionClass}
          >
            View
          </button>
        )}
        {!isLatest && (
          <button type="button" onClick={() => onRestoreVersion(rev.version)} className={actionClass}>
            Restore
          </button>
        )}
      </span>
    );
  };

  const rowClass = (from: number, to: number) =>
    activeDiffRange?.from === from && activeDiffRange.to === to ? "bg-[var(--bg-subtle)]" : "hover:bg-[var(--bg-subtle)]";
  const diffTitle = (from: number, to: number) =>
    from === 0 ? "See the first version" : `See what changed from v${from} to v${to}`;

  const renderSession = (group: RevisionSummary[]) => {
    const newest = group[0]!;
    const oldest = group[group.length - 1]!;
    const from = oldest.version - 1;
    return (
      <div className={`px-3 py-2.5 ${rowClass(from, newest.version)}`}>
        <button
          type="button"
          onClick={() => onCompareVersions(from, newest.version)}
          title={diffTitle(from, newest.version)}
          className="w-full text-left cursor-pointer flex flex-col gap-0.5"
        >
          <span className="w-full flex items-center gap-2 text-[12.5px]">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: colorForAuthor(newest.authorLabel, newest.authorType, presence) }}
            />
            <span className="font-semibold truncate">{newest.authorLabel}</span>
            <span className="ml-auto text-[11.5px] text-[var(--fg-muted)] shrink-0">{relativeTime(newest.createdAt)}</span>
          </span>
          {newest.message && (
            <span className="pl-3.5 text-[12px] leading-snug text-[var(--fg-muted)]">{newest.message}</span>
          )}
        </button>
        <div className="mt-1 pl-3.5 flex items-center gap-3 text-[11.5px] text-[var(--fg-muted)]">
          <span>
            {group.length > 1 ? `v${oldest.version}–v${newest.version}` : `v${newest.version}`}
            {newest.version === artifact.latestVersion ? " · latest" : ""}
          </span>
          {group.length > 1 && (
            <button
              type="button"
              aria-expanded={expanded.has(newest.id)}
              onClick={() => toggle(newest.id)}
              className={`${actionClass} underline underline-offset-2`}
            >
              {group.length} saves
            </button>
          )}
          {renderActions(newest)}
        </div>
      </div>
    );
  };

  const renderSave = (rev: RevisionSummary) => (
    <div
      className={`pl-[26px] pr-3 py-1.5 flex items-baseline gap-2 text-[11.5px] text-[var(--fg-muted)] ${rowClass(rev.version - 1, rev.version)}`}
    >
      <button
        type="button"
        onClick={() => onCompareVersions(rev.version - 1, rev.version)}
        title={diffTitle(rev.version - 1, rev.version)}
        className="min-w-0 flex-1 text-left truncate cursor-pointer"
      >
        <span className="font-semibold text-[var(--fg)]">v{rev.version}</span> {rev.message}
      </button>
      {renderActions(rev)}
    </div>
  );

  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {groups.map((group) => (
        <div key={group[0]!.id}>
          {renderSession(group)}
          {group.length > 1 && expanded.has(group[0]!.id) && (
            <div className="pb-1.5">
              {group.map((rev) => (
                <React.Fragment key={rev.id}>{renderSave(rev)}</React.Fragment>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};
