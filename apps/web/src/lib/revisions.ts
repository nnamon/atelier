import type { RevisionSummary } from "@atelier/shared";

const SESSION_GAP_MS = 10 * 60 * 1000;

/**
 * Autosave writes a revision every few edits, which buries the history. Consecutive revisions by
 * one author with no long pause form a single working session. Input and output are newest first.
 */
export function groupRevisions(revisions: RevisionSummary[]): RevisionSummary[][] {
  const groups: RevisionSummary[][] = [];
  for (const rev of revisions) {
    const group = groups[groups.length - 1];
    const later = group?.[group.length - 1];
    const sameSession =
      later &&
      later.authorType === rev.authorType &&
      later.authorLabel === rev.authorLabel &&
      Date.parse(later.createdAt) - Date.parse(rev.createdAt) < SESSION_GAP_MS;
    if (sameSession) group!.push(rev);
    else groups.push([rev]);
  }
  return groups;
}
