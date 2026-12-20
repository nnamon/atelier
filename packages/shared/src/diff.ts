export interface DiffLine {
  type: "context" | "add" | "del";
  content: string;
  oldLine?: number;
  newLine?: number;
}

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
