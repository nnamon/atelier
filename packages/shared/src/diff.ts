export interface DiffLine {
  type: "context" | "add" | "del";
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface InlineDiffSegment {
  type: "equal" | "del" | "add";
  text: string;
}

export type PairedDiffRow =
  | {
      kind: "context";
      content: string;
      oldLine?: number;
      newLine?: number;
    }
  | {
      kind: "modified";
      oldContent: string;
      newContent: string;
      oldLine?: number;
      newLine?: number;
      segments: InlineDiffSegment[];
    }
  | {
      kind: "del";
      content: string;
      oldLine?: number;
    }
  | {
      kind: "add";
      content: string;
      newLine?: number;
    };

export interface FileDiff {
  path: string;
  status: "added" | "modified" | "deleted" | "unchanged";
  additions: number;
  deletions: number;
  unified: string;
  lines: DiffLine[];
}

export interface TreeDiff {
  additions: number;
  deletions: number;
  files: FileDiff[];
  unified: string;
}

/** What changed from one version to another. 0 is before the first one. */
export interface VersionDiff {
  fromVersion: number;
  toVersion: number;
  diff: TreeDiff;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** The exact match below compares every pair. Past this many pairs it gets slow. */
const MAX_COMPARISONS = 250_000;

/**
 * Pairs up what two lists have in common, in order: the longest possible match for small inputs. Larger ones are first
 * split at items that occur once on both sides, so two small changes far apart in a long file stay two small changes.
 */
export function matchItems(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];

  const visit = (aStart: number, aStop: number, bStart: number, bStop: number): void => {
    while (aStart < aStop && bStart < bStop && a[aStart] === b[bStart]) pairs.push([aStart++, bStart++]);
    let tail = 0;
    while (aStart < aStop - tail && bStart < bStop - tail && a[aStop - 1 - tail] === b[bStop - 1 - tail]) tail++;
    const aEnd = aStop - tail;
    const bEnd = bStop - tail;

    if ((aEnd - aStart) * (bEnd - bStart) <= MAX_COMPARISONS) {
      matchExactly(aStart, aEnd, bStart, bEnd);
    } else {
      const anchors = uniqueAnchors(a, aStart, aEnd, b, bStart, bEnd);
      for (const [ai, bi] of anchors) {
        visit(aStart, ai, bStart, bi);
        pairs.push([ai, bi]);
        aStart = ai + 1;
        bStart = bi + 1;
      }
      if (anchors.length > 0) visit(aStart, aEnd, bStart, bEnd);
    }
    for (let i = 0; i < tail; i++) pairs.push([aEnd + i, bEnd + i]);
  };

  const matchExactly = (aStart: number, aEnd: number, bStart: number, bEnd: number): void => {
    const m = aEnd - aStart;
    const n = bEnd - bStart;
    if (m === 0 || n === 0) return;
    // best[i][j]: length of the longest match between what is left after i and after j.
    const best = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = best[i]!;
      const next = best[i + 1]!;
      for (let j = n - 1; j >= 0; j--) {
        row[j] = a[aStart + i] === b[bStart + j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < m && j < n; ) {
      if (a[aStart + i] === b[bStart + j]) pairs.push([aStart + i++, bStart + j++]);
      else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
      else j++;
    }
  };

  visit(0, a.length, 0, b.length);
  return pairs;
}

/** Items that occur exactly once in both ranges, reduced to the longest run that is in the same order in both. */
function uniqueAnchors(
  a: readonly string[],
  aStart: number,
  aEnd: number,
  b: readonly string[],
  bStart: number,
  bEnd: number
): Array<[number, number]> {
  const seen = new Map<string, { inA: number; inB: number; ai: number; bi: number }>();
  for (let i = aStart; i < aEnd; i++) {
    const item = seen.get(a[i]!);
    if (item) item.inA++;
    else seen.set(a[i]!, { inA: 1, inB: 0, ai: i, bi: -1 });
  }
  for (let j = bStart; j < bEnd; j++) {
    const item = seen.get(b[j]!);
    if (!item) continue;
    item.inB++;
    item.bi = j;
  }

  // Patience sorting: `tails[n]` ends the best run of length n + 1 so far.
  type Anchor = { ai: number; bi: number; previous: Anchor | undefined };
  const tails: Anchor[] = [];
  for (const { inA, inB, ai, bi } of seen.values()) {
    if (inA !== 1 || inB !== 1) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle]!.bi < bi) low = middle + 1;
      else high = middle;
    }
    tails[low] = { ai, bi, previous: tails[low - 1] };
  }
  const run: Array<[number, number]> = [];
  for (let anchor = tails.at(-1); anchor; anchor = anchor.previous) run.push([anchor.ai, anchor.bi]);
  return run.reverse();
}

/** Line by line, what was kept, removed and added. */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  const changesUpTo = (ai: number, bi: number) => {
    for (; i < ai; i++) out.push({ type: "del", content: a[i]!, oldLine: i + 1 });
    for (; j < bi; j++) out.push({ type: "add", content: b[j]!, newLine: j + 1 });
  };
  for (const [ai, bi] of matchItems(a, b)) {
    changesUpTo(ai, bi);
    out.push({ type: "context", content: a[i]!, oldLine: ++i, newLine: ++j });
  }
  changesUpTo(a.length, b.length);
  return out;
}

function renderUnifiedHunks(path: string, lines: DiffLine[], contextRadius = 3): string {
  const changedIdx: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.type !== "context") changedIdx.push(i);
  }
  if (changedIdx.length === 0) return "";

  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changedIdx) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(lines.length - 1, idx + contextRadius);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const out: string[] = [`--- a/${path}`, `+++ b/${path}`];
  for (const hunk of hunks) {
    const slice = lines.slice(hunk.start, hunk.end + 1);
    const oldStart = slice.find((l) => l.oldLine !== undefined)?.oldLine ?? 1;
    const newStart = slice.find((l) => l.newLine !== undefined)?.newLine ?? 1;
    const oldCount = slice.filter((l) => l.type !== "add").length;
    const newCount = slice.filter((l) => l.type !== "del").length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const line of slice) {
      const prefix = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
      out.push(`${prefix}${line.content}`);
    }
  }
  return out.join("\n");
}

export function computeFileDiff(
  path: string,
  oldText: string | undefined,
  newText: string | undefined
): FileDiff {
  if (oldText === undefined && newText !== undefined) {
    const lines = diffLines("", newText);
    return {
      path,
      status: "added",
      additions: lines.length,
      deletions: 0,
      lines,
      unified: renderUnifiedHunks(path, lines),
    };
  }
  if (oldText !== undefined && newText === undefined) {
    const lines = diffLines(oldText, "");
    return {
      path,
      status: "deleted",
      additions: 0,
      deletions: lines.length,
      lines,
      unified: renderUnifiedHunks(path, lines),
    };
  }
  const a = oldText ?? "";
  const b = newText ?? "";
  if (a === b) {
    return { path, status: "unchanged", additions: 0, deletions: 0, lines: [], unified: "" };
  }
  const lines = diffLines(a, b);
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.type === "add") additions++;
    if (line.type === "del") deletions++;
  }
  return {
    path,
    status: "modified",
    additions,
    deletions,
    lines,
    unified: renderUnifiedHunks(path, lines),
  };
}

export function computeTreeDiff(
  oldFiles: Record<string, string>,
  newFiles: Record<string, string>
): TreeDiff {
  const paths = Array.from(new Set([...Object.keys(oldFiles), ...Object.keys(newFiles)])).sort();
  const files: FileDiff[] = [];
  let additions = 0;
  let deletions = 0;

  for (const path of paths) {
    const fd = computeFileDiff(path, oldFiles[path], newFiles[path]);
    if (fd.status !== "unchanged") {
      files.push(fd);
      additions += fd.additions;
      deletions += fd.deletions;
    }
  }

  return {
    additions,
    deletions,
    files,
    unified: files.map((f) => f.unified).filter(Boolean).join("\n\n"),
  };
}

const INLINE_TOKEN_RE = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

/** Words, runs of white space, and single punctuation characters. Never splits an emoji. */
export function tokenizeInline(text: string): string[] {
  return text.match(INLINE_TOKEN_RE) ?? [];
}

function coalesceSegments(raw: InlineDiffSegment[]): InlineDiffSegment[] {
  const out: InlineDiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.type === seg.type) {
      prev.text += seg.text;
    } else {
      out.push({ type: seg.type, text: seg.text });
    }
  }
  return out;
}

/**
 * Word- and punctuation-level inline diff for Quip-style redline markup.
 */
export function diffInlineTokens(oldText: string, newText: string): InlineDiffSegment[] {
  const a = tokenizeInline(oldText);
  const b = tokenizeInline(newText);
  const segs: InlineDiffSegment[] = [];
  let i = 0;
  let j = 0;
  const changesUpTo = (ai: number, bi: number) => {
    segs.push({ type: "del", text: a.slice(i, ai).join("") }, { type: "add", text: b.slice(j, bi).join("") });
  };
  for (const [ai, bi] of matchItems(a, b)) {
    changesUpTo(ai, bi);
    segs.push({ type: "equal", text: a[ai]! });
    i = ai + 1;
    j = bi + 1;
  }
  changesUpTo(a.length, b.length);
  return coalesceSegments(segs);
}

function similarityScore(segments: InlineDiffSegment[], oldText: string, newText: string): number {
  const denom = Math.max(oldText.trim().length, newText.trim().length);
  if (denom === 0) return 0;
  let equalNonWs = 0;
  for (const s of segments) {
    if (s.type === "equal") {
      equalNonWs += s.text.replace(/\s+/g, "").length;
    }
  }
  return equalNonWs / denom;
}

/**
 * Pairs consecutive deletion/addition runs into inline-modified rows where lines
 * share meaningful overlap (Quip-style inline redlines), leaving unrelated lines
 * as clean standalone deletions and additions.
 */
export function pairDiffLines(lines: DiffLine[]): PairedDiffRow[] {
  const out: PairedDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.type === "context") {
      out.push({
        kind: "context",
        content: line.content,
        oldLine: line.oldLine,
        newLine: line.newLine,
      });
      i++;
      continue;
    }

    // Collect contiguous block of del / add lines
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i]!.type !== "context") {
      if (lines[i]!.type === "del") dels.push(lines[i]!);
      else adds.push(lines[i]!);
      i++;
    }

    if (dels.length === 0) {
      for (const a of adds) out.push({ kind: "add", content: a.content, newLine: a.newLine });
      continue;
    }
    if (adds.length === 0) {
      for (const d of dels) out.push({ kind: "del", content: d.content, oldLine: d.oldLine });
      continue;
    }

    // Order-preserving greedy matching across the small del/add window
    let di = 0;
    let ai = 0;
    while (di < dels.length && ai < adds.length) {
      const d = dels[di]!;
      const a = adds[ai]!;
      if (!d.content.trim() && !a.content.trim()) {
        out.push({
          kind: "context",
          content: a.content,
          oldLine: d.oldLine,
          newLine: a.newLine,
        });
        di++;
        ai++;
        continue;
      }

      const directSegs = diffInlineTokens(d.content, a.content);
      const directScore = similarityScore(directSegs, d.content, a.content);

      if (directScore >= 0.28) {
        out.push({
          kind: "modified",
          oldContent: d.content,
          newContent: a.content,
          oldLine: d.oldLine,
          newLine: a.newLine,
          segments: directSegs,
        });
        di++;
        ai++;
        continue;
      }

      // Look slightly ahead (up to 3 lines) to see if an inserted/deleted line shifted alignment
      let bestAddOffset = -1;
      let bestAddScore = 0.42;
      for (let k = 1; k <= 3 && ai + k < adds.length; k++) {
        const s = similarityScore(
          diffInlineTokens(d.content, adds[ai + k]!.content),
          d.content,
          adds[ai + k]!.content
        );
        if (s > bestAddScore) {
          bestAddScore = s;
          bestAddOffset = k;
        }
      }

      let bestDelOffset = -1;
      let bestDelScore = 0.42;
      for (let k = 1; k <= 3 && di + k < dels.length; k++) {
        const s = similarityScore(
          diffInlineTokens(dels[di + k]!.content, a.content),
          dels[di + k]!.content,
          a.content
        );
        if (s > bestDelScore) {
          bestDelScore = s;
          bestDelOffset = k;
        }
      }

      if (bestAddOffset > 0 && bestAddScore >= bestDelScore) {
        for (let k = 0; k < bestAddOffset; k++) {
          const added = adds[ai + k]!;
          out.push({ kind: "add", content: added.content, newLine: added.newLine });
        }
        ai += bestAddOffset;
      } else if (bestDelOffset > 0) {
        for (let k = 0; k < bestDelOffset; k++) {
          const deleted = dels[di + k]!;
          out.push({ kind: "del", content: deleted.content, oldLine: deleted.oldLine });
        }
        di += bestDelOffset;
      } else {
        out.push({ kind: "del", content: d.content, oldLine: d.oldLine });
        di++;
      }
    }

    while (di < dels.length) {
      const d = dels[di++]!;
      out.push({ kind: "del", content: d.content, oldLine: d.oldLine });
    }
    while (ai < adds.length) {
      const a = adds[ai++]!;
      out.push({ kind: "add", content: a.content, newLine: a.newLine });
    }
  }

  return out;
}
