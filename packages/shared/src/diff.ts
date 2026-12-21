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

function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/**
 * Clean LCS-based line diff with graceful fallback for very large files.
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  if (a.length === 0 && b.length === 0) return [];
  if (oldText === newText) {
    return a.map((content, idx) => ({
      type: "context",
      content,
      oldLine: idx + 1,
      newLine: idx + 1,
    }));
  }

  // Trim shared prefix/suffix for fast performance on large files
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push({ type: "context", content: a[i]!, oldLine: i + 1, newLine: i + 1 });
  }

  const m = aMid.length;
  const n = bMid.length;

  // Guard against quadratic blowup on huge minified files
  if (m * n > 250_000) {
    for (let i = 0; i < m; i++) {
      out.push({ type: "del", content: aMid[i]!, oldLine: prefix + i + 1 });
    }
    for (let j = 0; j < n; j++) {
      out.push({ type: "add", content: bMid[j]!, newLine: prefix + j + 1 });
    }
  } else {
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = dp[i]!;
      const next = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) {
          row[j] = (next[j + 1] ?? 0) + 1;
        } else {
          const down = next[j] ?? 0;
          const right = row[j + 1] ?? 0;
          row[j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        out.push({
          type: "context",
          content: aMid[i]!,
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
        });
        i++;
        j++;
      } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
        out.push({ type: "del", content: aMid[i]!, oldLine: prefix + i + 1 });
        i++;
      } else {
        out.push({ type: "add", content: bMid[j]!, newLine: prefix + j + 1 });
        j++;
      }
    }
    while (i < m) {
      out.push({ type: "del", content: aMid[i]!, oldLine: prefix + i + 1 });
      i++;
    }
    while (j < n) {
      out.push({ type: "add", content: bMid[j]!, newLine: prefix + j + 1 });
      j++;
    }
  }

  for (let s = 0; s < suffix; s++) {
    const ai = a.length - suffix + s;
    const bi = b.length - suffix + s;
    out.push({ type: "context", content: a[ai]!, oldLine: ai + 1, newLine: bi + 1 });
  }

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

function tokenizeInline(text: string): string[] {
  if (!text) return [];
  return text.match(INLINE_TOKEN_RE) ?? [text];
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
  if (oldText === newText) {
    return oldText ? [{ type: "equal", text: oldText }] : [];
  }
  if (!oldText) return [{ type: "add", text: newText }];
  if (!newText) return [{ type: "del", text: oldText }];

  const a = tokenizeInline(oldText);
  const b = tokenizeInline(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const segs: InlineDiffSegment[] = [];

  if (prefix > 0) {
    segs.push({ type: "equal", text: a.slice(0, prefix).join("") });
  }

  const m = aMid.length;
  const n = bMid.length;

  if (m === 0 && n > 0) {
    segs.push({ type: "add", text: bMid.join("") });
  } else if (n === 0 && m > 0) {
    segs.push({ type: "del", text: aMid.join("") });
  } else if (m * n > 40_000) {
    segs.push({ type: "del", text: aMid.join("") });
    segs.push({ type: "add", text: bMid.join("") });
  } else {
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = dp[i]!;
      const next = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) {
          row[j] = (next[j + 1] ?? 0) + 1;
        } else {
          const down = next[j] ?? 0;
          const right = row[j + 1] ?? 0;
          row[j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        segs.push({ type: "equal", text: aMid[i]! });
        i++;
        j++;
      } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
        segs.push({ type: "del", text: aMid[i]! });
        i++;
      } else {
        segs.push({ type: "add", text: bMid[j]! });
        j++;
      }
    }
    while (i < m) {
      segs.push({ type: "del", text: aMid[i]! });
      i++;
    }
    while (j < n) {
      segs.push({ type: "add", text: bMid[j]! });
      j++;
    }
  }

  if (suffix > 0) {
    segs.push({ type: "equal", text: a.slice(a.length - suffix).join("") });
  }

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
