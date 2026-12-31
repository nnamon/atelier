import React, { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  diffInlineTokens,
  pairDiffLines,
  type ArtifactDetail,
  type FileDiff,
  type InlineDiffSegment,
  type PairedDiffRow,
  type TreeDiff,
} from "@atelier/shared";
import {
  ArrowDown,
  ArrowUp,
  Code2,
  Eye,
  FileText,
  GitCompare,
  RotateCcw,
  X,
} from "lucide-react";

import { keyName, stage } from "../lib/keyboard.js";
import { useRenderedMarkdown } from "../lib/markdownEnhance.js";

interface RevisionDiffViewProps {
  artifact: ArtifactDetail;
  fromVersion: number;
  toVersion: number;
  diff: TreeDiff | null;
  loading: boolean;
  error: string | null;
  isPhone: boolean;
  onChangeRange: (from: number, to: number) => void;
  onViewSnapshot: (version: number) => void;
  onRestoreVersion: (version: number) => Promise<void>;
  onClose: () => void;
  /** Loads images on lines that did not change. */
  resolveUrl?: (href: string) => string | null;
}

type DiffScope = "full" | "changes";
type DiffRenderMode = "quip" | "raw";

/** Drawing more lines than this takes a browser seconds. */
const LINES_AT_ONCE = 20_000;

interface HunkSection {
  kind: "changed" | "collapsed";
  hunkIndex?: number;
  startIdx: number;
  rows: PairedDiffRow[];
}

function isMarkdownPath(path: string, artifactKind: ArtifactDetail["kind"]): boolean {
  if (/\.(md|markdown|mdx)$/i.test(path)) return true;
  if (/\.[^/]+$/.test(path)) return false;
  if (artifactKind === "markdown") return true;
  if (artifactKind === "deck") return true;
  return false;
}

const BINARY_EXT_RE =
  /\.(pyc|pyo|bin|exe|o|so|dylib|dll|wasm|png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|tar|tgz|7z|glb|gltf|mp3|mp4|wav|woff2?|ttf|otf)$/i;

function isBinaryFileDiff(file: FileDiff): boolean {
  if (BINARY_EXT_RE.test(file.path)) return true;
  let totalChars = 0;
  let suspiciousChars = 0;
  const sampleLimit = Math.min(file.lines.length, 40);
  for (let i = 0; i < sampleLimit; i++) {
    const s = file.lines[i]!.content;
    for (let j = 0; j < s.length; j++) {
      const code = s.charCodeAt(j);
      totalChars++;
      if (code === 0 || code === 0xfffd || (code < 32 && code !== 9 && code !== 10 && code !== 13)) {
        suspiciousChars++;
      }
    }
  }
  return totalChars > 0 && suspiciousChars / totalChars > 0.04;
}

function formatRelativeTime(iso: string): string {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(iso).toLocaleDateString();
}

/** Render light inline markdown (**bold**, `code`) inside a plain text chunk. */
function renderLightInline(text: string, keyPrefix: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      parts.push(text.slice(last, m.index));
    }
    const token = m[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(<code key={`${keyPrefix}-c-${idx++}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={`${keyPrefix}-b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else {
      parts.push(token);
    }
    last = m.index + token.length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts.length === 1 ? parts[0] : parts;
}

/** Syntax `renderLightInline` leaves raw: images, links, wikilinks, footnotes, math. */
const RICH_INLINE = /!?\[[^\]]*\]\(|\[\[|\[\^|\$[^\s]|\*[^*\s]|~~/;

/**
 * An unchanged line, rendered as it reads in the document. Changed lines keep their raw syntax,
 * because there a link target or an image path may be exactly what changed.
 */
const UnchangedLine: React.FC<{ text: string; resolveUrl?: (href: string) => string | null }> = ({ text, resolveUrl }) => {
  // Footnote definitions live elsewhere in the file, so a lone reference would not resolve.
  const html = useRenderedMarkdown(text.replace(/\[\^([^\]\s]+)\]/g, "<sup>$1</sup>"), { resolveUrl });
  const inner = html.match(/^<p[^>]*>([\s\S]*)<\/p>\s*$/)?.[1];
  if (inner === undefined || inner.includes("<p")) return <>{renderLightInline(text, "u")}</>;
  return <span dangerouslySetInnerHTML={{ __html: inner }} />;
};

/** Index of the row that closes the document's frontmatter, or -1. */
function frontmatterEnd(rows: PairedDiffRow[]): number {
  const text = (r: PairedDiffRow) => rowText(r).trim();
  if (rows.length < 3 || text(rows[0]!) !== "---") return -1;
  const end = rows.findIndex((r, i) => i > 0 && text(r) === "---");
  return end > 1 && rows.slice(1, end).some((r) => /^[\w-]+\s*:/.test(text(r))) ? end : -1;
}

function renderInlineSegments(
  segments: InlineDiffSegment[],
  lightMarkdown: boolean,
  keyPrefix: string
): React.ReactNode {
  return segments.map((seg, i) => {
    const body = lightMarkdown ? renderLightInline(seg.text, `${keyPrefix}-${i}`) : seg.text;
    if (seg.type === "del") {
      return (
        <del key={`${keyPrefix}-d-${i}`} className="sp-diff-del">
          {body}
        </del>
      );
    }
    if (seg.type === "add") {
      return (
        <ins key={`${keyPrefix}-a-${i}`} className="sp-diff-ins">
          {body}
        </ins>
      );
    }
    return <React.Fragment key={`${keyPrefix}-e-${i}`}>{body}</React.Fragment>;
  });
}

function stripLeadingPrefix(
  segments: InlineDiffSegment[],
  prefixLen: number
): InlineDiffSegment[] {
  if (prefixLen <= 0) return segments;
  let remaining = prefixLen;
  const out: InlineDiffSegment[] = [];
  for (const seg of segments) {
    if (remaining <= 0) {
      out.push(seg);
      continue;
    }
    if (seg.type === "del") {
      // Deleted prefix stays hidden when stripping matching structural syntax only from equal/new
      continue;
    }
    if (seg.text.length <= remaining) {
      remaining -= seg.text.length;
    } else {
      out.push({ type: seg.type, text: seg.text.slice(remaining) });
      remaining = 0;
    }
  }
  return out;
}

const rowText = (r: PairedDiffRow) => (r.kind === "modified" ? r.newContent : r.content);

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.startsWith("|") && t.includes("|", 1);
}

function isTableSeparatorRow(line: string): boolean {
  const t = line.trim();
  if (!isTableRow(t)) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(t);
}

function splitTableCells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map((c) => c.trim());
}

/** Build display sections, optionally collapsing long unchanged stretches. */
function buildSections(
  rows: PairedDiffRow[],
  scope: DiffScope,
  expandedBlocks: Set<number>,
  contextRadius = 3
): { sections: HunkSection[]; changeCount: number } {
  // A changed row takes its whole table along: split into pieces, the columns would no longer line up.
  const inChangedTable = new Set<PairedDiffRow>();
  for (let i = 0; i < rows.length; i++) {
    let end = i;
    while (end < rows.length && isTableRow(rowText(rows[end]!))) end++;
    if (end === i) continue;
    const table = rows.slice(i, end);
    if (table.length <= 60 && table.some((r) => r.kind !== "context")) table.forEach((r) => inChangedTable.add(r));
    i = end;
  }
  const isChanged = (r: PairedDiffRow) => r.kind !== "context" || inChangedTable.has(r);

  // Count distinct change hunks (contiguous runs of changed rows)
  const hunkIdByRow = new Map<number, number>();
  let hunkCount = 0;
  let inChange = false;
  for (let i = 0; i < rows.length; i++) {
    if (isChanged(rows[i]!)) {
      if (!inChange) {
        hunkCount++;
        inChange = true;
      }
      hunkIdByRow.set(i, hunkCount - 1);
    } else {
      inChange = false;
    }
  }

  if (scope === "full" || hunkCount === 0) {
    // Group rows cleanly so each change hunk has its own navigable anchor wrapper
    const sections: HunkSection[] = [];
    let i = 0;
    while (i < rows.length) {
      const hId = hunkIdByRow.get(i);
      if (hId !== undefined) {
        const start = i;
        const chunk: PairedDiffRow[] = [];
        while (i < rows.length && hunkIdByRow.get(i) === hId) {
          chunk.push(rows[i]!);
          i++;
        }
        sections.push({ kind: "changed", hunkIndex: hId, startIdx: start, rows: chunk });
      } else {
        const start = i;
        const chunk: PairedDiffRow[] = [];
        while (i < rows.length && hunkIdByRow.get(i) === undefined) {
          chunk.push(rows[i]!);
          i++;
        }
        sections.push({ kind: "changed", startIdx: start, rows: chunk });
      }
    }
    return { sections, changeCount: hunkCount };
  }

  // Changes-only mode: mark rows within contextRadius of any changed row as visible
  const visible = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    if (isChanged(rows[i]!)) {
      const lo = Math.max(0, i - contextRadius);
      const hi = Math.min(rows.length - 1, i + contextRadius);
      for (let j = lo; j <= hi; j++) visible[j] = 1;
    }
  }

  const sections: HunkSection[] = [];
  let i = 0;
  while (i < rows.length) {
    if (!visible[i]) {
      const start = i;
      const chunk: PairedDiffRow[] = [];
      while (i < rows.length && !visible[i]) {
        chunk.push(rows[i]!);
        i++;
      }
      if (expandedBlocks.has(start) || chunk.length <= 2) {
        sections.push({ kind: "changed", startIdx: start, rows: chunk });
      } else {
        sections.push({ kind: "collapsed", startIdx: start, rows: chunk });
      }
    } else {
      const hId = hunkIdByRow.get(i);
      if (hId !== undefined) {
        const start = i;
        const chunk: PairedDiffRow[] = [];
        while (i < rows.length && hunkIdByRow.get(i) === hId) {
          chunk.push(rows[i]!);
          i++;
        }
        sections.push({ kind: "changed", hunkIndex: hId, startIdx: start, rows: chunk });
      } else {
        const start = i;
        const chunk: PairedDiffRow[] = [];
        while (i < rows.length && visible[i] && hunkIdByRow.get(i) === undefined) {
          chunk.push(rows[i]!);
          i++;
        }
        sections.push({ kind: "changed", startIdx: start, rows: chunk });
      }
    }
  }

  return { sections, changeCount: hunkCount };
}

const drawnLines = (section: HunkSection) => (section.kind === "collapsed" ? 1 : section.rows.length);

/** As many sections as have so many lines. The last one may be cut. */
function firstSections(sections: HunkSection[], maxLines: number): HunkSection[] {
  const out: HunkSection[] = [];
  let room = maxLines;
  for (const section of sections) {
    if (room <= 0) break;
    out.push(drawnLines(section) > room ? { ...section, rows: section.rows.slice(0, room) } : section);
    room -= drawnLines(section);
  }
  return out;
}

/** Precompute whether each row index lies inside a fenced code block (```). */
function computeCodeFenceMask(rows: PairedDiffRow[]): boolean[] {
  const mask: boolean[] = new Array(rows.length).fill(false);
  let inFence = false;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const text = r.kind === "modified" ? r.newContent : r.content;
    const isFenceLine = /^\s*(`{3,}|~{3,})/.test(text);
    if (isFenceLine) {
      mask[i] = true;
      // Don't double-toggle on deleted fence lines unless it's not paired
      if (r.kind !== "del") {
        inFence = !inFence;
      }
    } else {
      mask[i] = inFence;
    }
  }
  return mask;
}

export const RevisionDiffView: React.FC<RevisionDiffViewProps> = ({
  artifact,
  fromVersion,
  toVersion,
  diff,
  loading,
  error,
  isPhone,
  onChangeRange,
  onViewSnapshot,
  onRestoreVersion,
  onClose,
  resolveUrl,
}) => {
  const [scope, setScope] = useState<DiffScope>("full");
  const [activeFilePath, setActiveFilePath] = useState<string>("");
  const [renderMode, setRenderMode] = useState<DiffRenderMode>("quip");
  const [activeHunk, setActiveHunk] = useState<number>(0);
  const [expandedBlocks, setExpandedBlocks] = useState<Set<number>>(() => new Set());
  const [maxLines, setMaxLines] = useState(LINES_AT_ONCE);
  const [restoring, setRestoring] = useState(false);

  const hunkRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollerRef = useRef<HTMLDivElement>(null);

  const changedFiles = useMemo(() => {
    const raw = diff?.files ?? [];
    if (raw.length <= 1) return raw;
    return [...raw].sort((a, b) => {
      if (a.path === artifact.entryFile) return -1;
      if (b.path === artifact.entryFile) return 1;
      return a.path.localeCompare(b.path);
    });
  }, [diff?.files, artifact.entryFile]);

  // Select best default changed file (prefer entryFile, then first non-binary text file)
  useEffect(() => {
    if (changedFiles.length === 0) {
      setActiveFilePath("");
      return;
    }
    setActiveFilePath((prev) => {
      if (prev && changedFiles.some((f) => f.path === prev)) return prev;
      const entry = changedFiles.find((f) => f.path === artifact.entryFile);
      if (entry) return entry.path;
      const firstText = changedFiles.find((f) => !isBinaryFileDiff(f));
      return firstText ? firstText.path : changedFiles[0]!.path;
    });
  }, [changedFiles, artifact.entryFile]);

  const activeFile: FileDiff | null = useMemo(() => {
    if (changedFiles.length === 0) return null;
    return changedFiles.find((f) => f.path === activeFilePath) ?? changedFiles[0]!;
  }, [changedFiles, activeFilePath]);

  const isBinaryActive = activeFile ? isBinaryFileDiff(activeFile) : false;

  const supportsQuipMarkdown = activeFile
    ? !isBinaryActive && isMarkdownPath(activeFile.path, artifact.kind)
    : artifact.kind === "markdown";

  const pairedRows = useMemo(() => {
    if (!activeFile || isBinaryActive) return [];
    return pairDiffLines(activeFile.lines);
  }, [activeFile, isBinaryActive]);

  const codeFenceMask = useMemo(
    () => (supportsQuipMarkdown ? computeCodeFenceMask(pairedRows) : []),
    [pairedRows, supportsQuipMarkdown]
  );

  const frontEnd = useMemo(
    () => (supportsQuipMarkdown ? frontmatterEnd(pairedRows) : -1),
    [pairedRows, supportsQuipMarkdown]
  );

  const { sections, changeCount } = useMemo(
    () => buildSections(pairedRows, scope, expandedBlocks, 3),
    [pairedRows, scope, expandedBlocks]
  );

  const drawnSections = useMemo(() => firstSections(sections, maxLines), [sections, maxLines]);
  const lineCount = useMemo(() => sections.reduce((sum, section) => sum + drawnLines(section), 0), [sections]);
  const moreLines = lineCount > maxLines && (
    <button
      type="button"
      onClick={() => setMaxLines(maxLines + LINES_AT_ONCE)}
      className="sp-btn sp-btn-ghost sp-btn-lg mx-auto my-6 !flex"
    >
      Show more ({(lineCount - maxLines).toLocaleString()} lines left)
    </button>
  );

  // Reset expansions & jump to Change #1 whenever comparison range or file changes
  useEffect(() => {
    setMaxLines(LINES_AT_ONCE);
    setExpandedBlocks(new Set());
    setActiveHunk(0);
    hunkRefs.current.clear();
  }, [fromVersion, toVersion, activeFile?.path]);

  useEffect(() => {
    if (loading || changeCount === 0) return;
    const timer = window.setTimeout(() => {
      const node = hunkRefs.current.get(0);
      if (node) {
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [loading, changeCount, fromVersion, toVersion, activeFile?.path, scope, renderMode]);

  const jumpToHunk = (nextIdx: number) => {
    if (changeCount === 0) return;
    const wrapped = ((nextIdx % changeCount) + changeCount) % changeCount;
    setActiveHunk(wrapped);
    if (!hunkRefs.current.has(wrapped)) {
      const upTo = sections.findIndex((section) => section.hunkIndex === wrapped);
      const linesBefore = sections.slice(0, upTo).reduce((sum, section) => sum + drawnLines(section), 0);
      flushSync(() => setMaxLines(linesBefore + LINES_AT_ONCE));
    }
    const node = hunkRefs.current.get(wrapped);
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  // Keyboard navigation: Esc closes, Alt+Down / Alt+Up steps through changes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (!inInput && ((e.altKey && e.key === "ArrowDown") || keyName(e) === "j")) {
        e.preventDefault();
        jumpToHunk(activeHunk + 1);
      } else if (!inInput && ((e.altKey && e.key === "ArrowUp") || keyName(e) === "k")) {
        e.preventDefault();
        jumpToHunk(activeHunk - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeHunk, changeCount, onClose]);

  const revisionsAsc = useMemo(
    () => [...artifact.revisions].sort((a, b) => a.version - b.version),
    [artifact.revisions]
  );

  const toRevisionMeta = useMemo(
    () => artifact.revisions.find((r) => r.version === toVersion) ?? null,
    [artifact.revisions, toVersion]
  );

  const renderMarkdownRow = (
    row: PairedDiffRow,
    absIdx: number,
    inFence: boolean
  ): React.ReactNode => {
    const text = row.kind === "modified" ? row.newContent : row.content;

    // Fenced code block lines
    if (inFence) {
      const isFenceMarker = /^\s*(`{3,}|~{3,})/.test(text);
      const rowCls =
        row.kind === "add"
          ? "sp-diff-block-add"
          : row.kind === "del"
            ? "sp-diff-block-del"
            : row.kind === "modified"
              ? "sp-diff-block-mod"
              : "border-l-[3px] border-transparent";
      return (
        <div
          key={absIdx}
          className={`px-3 py-0.5 mono text-[12.5px] leading-relaxed bg-[var(--bg-subtle)] whitespace-pre-wrap break-words ${rowCls} ${
            isFenceMarker ? "text-[var(--fg-muted)] text-[11px]" : ""
          }`}
        >
          {row.kind === "modified" ? (
            renderInlineSegments(row.segments, false, `c-${absIdx}`)
          ) : row.kind === "del" ? (
            <del className="sp-diff-del">{row.content || " "}</del>
          ) : row.kind === "add" ? (
            <ins className="sp-diff-ins">{row.content || " "}</ins>
          ) : (
            row.content || " "
          )}
        </div>
      );
    }

    // Blank spacer line
    if (!text.trim() && (row.kind !== "modified" || !row.oldContent.trim())) {
      return <div key={absIdx} className="h-3" />;
    }

    if (absIdx <= frontEnd && row.kind === "context") {
      if (text.trim() === "---") return null;
      return (
        <div key={absIdx} className="pl-3.5 mono text-[12px] leading-relaxed text-[var(--fg-muted)]">
          {text}
        </div>
      );
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(text) && row.kind === "context") {
      return <hr key={absIdx} className="my-4 border-0 border-t border-[var(--border)]" />;
    }

    const rowCls =
      row.kind === "add"
        ? "sp-diff-block-add pl-3 pr-2 py-1 my-1 rounded-[2px]"
        : row.kind === "del"
          ? "sp-diff-block-del pl-3 pr-2 py-1 my-1 rounded-[2px]"
          : row.kind === "modified"
            ? "sp-diff-block-mod pl-3 pr-2 py-1 my-1 rounded-[2px]"
            : "pl-3.5 py-0.5";

    const renderBody = (stripLen = 0) => {
      if (row.kind === "modified") {
        const segs = stripLeadingPrefix(row.segments, stripLen);
        return renderInlineSegments(segs, true, `m-${absIdx}`);
      }
      const sliced = stripLen > 0 ? text.slice(stripLen) : text;
      if (row.kind === "del") {
        return <del className="sp-diff-del">{renderLightInline(sliced, `d-${absIdx}`)}</del>;
      }
      if (row.kind === "add") {
        return <ins className="sp-diff-ins">{renderLightInline(sliced, `a-${absIdx}`)}</ins>;
      }
      return RICH_INLINE.test(sliced) ? (
        <UnchangedLine text={sliced} resolveUrl={resolveUrl} />
      ) : (
        renderLightInline(sliced, `e-${absIdx}`)
      );
    };

    // Headings (#, ##, ###, ####)
    const headingMatch = text.match(/^(#{1,4})\s+/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const prefixLen = headingMatch[0].length;
      const sizeCls =
        level === 1
          ? "text-[26px] md:text-[30px] font-bold tracking-tight leading-tight mt-5 mb-2"
          : level === 2
            ? "text-[20px] md:text-[22px] font-semibold tracking-tight leading-snug mt-5 mb-1.5"
            : level === 3
              ? "text-[17px] md:text-[18px] font-semibold leading-snug mt-4 mb-1"
              : "text-[15.5px] font-semibold mt-3 mb-1";
      return (
        <div key={absIdx} className={`${sizeCls} ${rowCls}`}>
          {renderBody(prefixLen)}
        </div>
      );
    }

    // Blockquotes
    const quoteMatch = text.match(/^>\s?/);
    if (quoteMatch) {
      const callout = row.kind === "context" ? text.match(/^>\s*\[!(\w+)\][+-]?\s*(.*)$/) : null;
      return (
        <blockquote
          key={absIdx}
          className={`my-1.5 ml-1 border-l-2 border-[var(--border)] bg-[var(--bg-subtle)]/60 text-[var(--fg-muted)] ${rowCls}`}
        >
          {callout ? (
            <strong>{callout[2] || callout[1]![0]!.toUpperCase() + callout[1]!.slice(1).toLowerCase()}</strong>
          ) : (
            renderBody(quoteMatch[0].length)
          )}
        </blockquote>
      );
    }

    // Unordered list items
    const ulMatch = text.match(/^(\s*)[-*+]\s+/);
    if (ulMatch) {
      const indent = Math.min(3, Math.floor(ulMatch[1]!.length / 2));
      // A ticked box is a change worth seeing as text, so only settled tasks get a checkbox.
      const task = row.kind === "modified" ? null : text.slice(ulMatch[0].length).match(/^\[([ xX])\]\s+/);
      return (
        <div
          key={absIdx}
          style={{ marginLeft: `${indent * 22}px` }}
          className={`flex items-baseline gap-2 ${rowCls}`}
        >
          {task ? (
            <input type="checkbox" className="md-task shrink-0" checked={task[1] !== " "} disabled readOnly />
          ) : (
            <span className="text-[var(--fg-muted)] select-none shrink-0">•</span>
          )}
          <div className="min-w-0 flex-1">{renderBody(ulMatch[0].length + (task?.[0].length ?? 0))}</div>
        </div>
      );
    }

    // Ordered list items
    const olMatch = text.match(/^(\s*)(\d+\.)\s+/);
    if (olMatch) {
      const indent = Math.min(3, Math.floor(olMatch[1]!.length / 2));
      return (
        <div
          key={absIdx}
          style={{ marginLeft: `${indent * 22}px` }}
          className={`flex items-baseline gap-2 ${rowCls}`}
        >
          <span className="mono text-[12px] text-[var(--fg-muted)] select-none shrink-0">
            {olMatch[2]}
          </span>
          <div className="min-w-0 flex-1">{renderBody(olMatch[0].length)}</div>
        </div>
      );
    }

    // Standard prose paragraph line
    return (
      <p key={absIdx} className={`m-0 ${rowCls}`}>
        {renderBody(0)}
      </p>
    );
  };

  /** Render a group of rows in Quip Markdown mode, grouping contiguous Markdown tables cleanly. */
  const renderMarkdownSectionRows = (rows: PairedDiffRow[], startIdx: number) => {
    const elements: React.ReactNode[] = [];
    let i = 0;

    while (i < rows.length) {
      const absIdx = startIdx + i;
      const r = rows[i]!;
      const inFence = codeFenceMask[absIdx] ?? false;
      const lineText = r.kind === "modified" ? r.newContent : r.content;

      if (!inFence && isTableRow(lineText)) {
        // Collect contiguous table rows
        const tableRows: Array<{ row: PairedDiffRow; absIdx: number }> = [];
        while (i < rows.length) {
          const idx = startIdx + i;
          const candidate = rows[i]!;
          const txt = candidate.kind === "modified" ? candidate.newContent : candidate.content;
          if ((codeFenceMask[idx] ?? false) || !isTableRow(txt)) break;
          tableRows.push({ row: candidate, absIdx: idx });
          i++;
        }

        // Filter out pure separator lines (`|---|---|`)
        const dataRows = tableRows.filter(({ row: tr }) => {
          const t = tr.kind === "modified" ? tr.newContent : tr.content;
          return !isTableSeparatorRow(t);
        });

        if (dataRows.length > 0) {
          elements.push(
            <div
              key={`tbl-${absIdx}`}
              className="my-3 w-full max-w-full overflow-x-auto border border-[var(--border)] bg-[var(--bg)]"
            >
              <table className="w-max min-w-full border-collapse text-[13.5px] leading-snug">
                <tbody>
                  {dataRows.map(({ row: tr, absIdx: rIdx }, rowPos) => {
                    const isHeader =
                      rowPos === 0 &&
                      tableRows.length > 1 &&
                      isTableSeparatorRow(
                        tableRows[1]!.row.kind === "modified"
                          ? tableRows[1]!.row.newContent
                          : tableRows[1]!.row.content
                      );

                    if (tr.kind === "modified") {
                      const oldCells = splitTableCells(tr.oldContent);
                      const newCells = splitTableCells(tr.newContent);
                      const cols = Math.max(oldCells.length, newCells.length);
                      return (
                        <tr
                          key={rIdx}
                          className="sp-diff-block-mod border-b border-[var(--border)] last:border-b-0"
                        >
                          {Array.from({ length: cols }, (_, ci) => {
                            const oc = oldCells[ci] ?? "";
                            const nc = newCells[ci] ?? "";
                            const segs = diffInlineTokens(oc, nc);
                            const Tag = isHeader ? "th" : "td";
                            return (
                              <Tag
                                key={ci}
                                className={`text-left align-top px-3 py-2 border-r border-[var(--border-subtle)] last:border-r-0 max-w-[320px] ${
                                  isHeader
                                    ? "mono text-[11px] uppercase tracking-wider text-[var(--fg-muted)] bg-[var(--bg-subtle)] font-semibold"
                                    : ""
                                }`}
                              >
                                {renderInlineSegments(segs, true, `tc-${rIdx}-${ci}`)}
                              </Tag>
                            );
                          })}
                        </tr>
                      );
                    }

                    const cells = splitTableCells(tr.content);
                    const trCls =
                      tr.kind === "add"
                        ? "sp-diff-block-add"
                        : tr.kind === "del"
                          ? "sp-diff-block-del"
                          : "";
                    return (
                      <tr
                        key={rIdx}
                        className={`${trCls} border-b border-[var(--border)] last:border-b-0`}
                      >
                        {cells.map((cell, ci) => {
                          const Tag = isHeader ? "th" : "td";
                          return (
                            <Tag
                              key={ci}
                              className={`text-left align-top px-3 py-2 border-r border-[var(--border-subtle)] last:border-r-0 max-w-[320px] ${
                                isHeader
                                  ? "mono text-[11px] uppercase tracking-wider text-[var(--fg-muted)] bg-[var(--bg-subtle)] font-semibold"
                                  : ""
                              }`}
                            >
                              {tr.kind === "del" ? (
                                <del className="sp-diff-del">
                                  {renderLightInline(cell, `td-${rIdx}-${ci}`)}
                                </del>
                              ) : tr.kind === "add" ? (
                                <ins className="sp-diff-ins">
                                  {renderLightInline(cell, `ta-${rIdx}-${ci}`)}
                                </ins>
                              ) : (
                                renderLightInline(cell, `te-${rIdx}-${ci}`)
                              )}
                            </Tag>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        }
        continue;
      }

      elements.push(renderMarkdownRow(r, absIdx, inFence));
      i++;
    }

    return elements;
  };

  const renderCodeRow = (row: PairedDiffRow, absIdx: number) => {
    const marker =
      row.kind === "add" ? "+" : row.kind === "del" ? "−" : row.kind === "modified" ? "~" : " ";
    const rowCls =
      row.kind === "add"
        ? "sp-diff-block-add"
        : row.kind === "del"
          ? "sp-diff-block-del"
          : row.kind === "modified"
            ? "sp-diff-block-mod"
            : "border-l-[3px] border-transparent";
    const markerCls =
      row.kind === "add"
        ? "text-[var(--diff-add-border)] font-bold"
        : row.kind === "del"
          ? "text-[var(--diff-del-border)] font-bold"
          : row.kind === "modified"
            ? "text-[var(--diff-mod-border)] font-bold"
            : "text-[var(--fg-muted)]/50";

    const oldNum = row.kind === "add" ? "" : row.oldLine ?? "";
    const newNum = row.kind === "del" ? "" : row.newLine ?? "";

    return (
      <div
        key={absIdx}
        className={`flex items-stretch mono text-[12px] leading-[1.6] ${rowCls} border-b border-[var(--border-subtle)]/40`}
      >
        {!isPhone && (
          <span className="w-10 px-1.5 text-right select-none text-[11px] text-[var(--fg-muted)] shrink-0 border-r border-[var(--border-subtle)]">
            {oldNum}
          </span>
        )}
        <span className="w-10 px-1.5 text-right select-none text-[11px] text-[var(--fg-muted)] shrink-0 border-r border-[var(--border-subtle)]">
          {newNum || oldNum}
        </span>
        <span className={`w-5 text-center select-none shrink-0 ${markerCls}`}>{marker}</span>
        <div className="flex-1 min-w-0 px-2 whitespace-pre-wrap break-words">
          {row.kind === "modified" ? (
            renderInlineSegments(row.segments, false, `r-${absIdx}`)
          ) : row.kind === "del" ? (
            <del className="sp-diff-del">{row.content || " "}</del>
          ) : row.kind === "add" ? (
            <ins className="sp-diff-ins">{row.content || " "}</ins>
          ) : (
            row.content || " "
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="revision-diff-view"
      className="w-full h-full flex flex-col bg-[var(--bg)] text-[var(--fg)] overflow-hidden"
    >
      {/* Top Diff Control Header */}
      <div className="border-b border-[var(--border)] bg-[var(--bg-subtle)] shrink-0">
        {/* Row 1: Version Pickers + Stats + Actions */}
        <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="inline-flex items-center gap-1 mono text-[11px] font-semibold uppercase tracking-wider text-[var(--fg)]">
              <GitCompare size={12} />
              {!isPhone && <span>Changes</span>}
            </span>

            <select
              aria-label="Compare from revision"
              value={fromVersion}
              onChange={(e) => {
                const nextFrom = Number(e.target.value);
                onChangeRange(nextFrom, Math.max(nextFrom, toVersion));
              }}
              className="sp-select !w-auto !py-0.5 !px-1.5 mono text-[16px] md:text-[11px]"
            >
              <option value={0}>{isPhone ? "v0" : "v0 (empty)"}</option>
              {revisionsAsc.map((r) => (
                <option key={r.id} value={r.version} disabled={r.version > toVersion}>
                  {isPhone ? `v${r.version}` : `v${r.version} (${r.authorLabel})`}
                </option>
              ))}
            </select>

            <span className="mono text-[11px] text-[var(--fg-muted)]">→</span>

            <select
              aria-label="Compare to revision"
              value={toVersion}
              onChange={(e) => {
                const nextTo = Number(e.target.value);
                const nextFrom = fromVersion > nextTo ? Math.max(0, nextTo - 1) : fromVersion;
                onChangeRange(nextFrom, nextTo);
              }}
              className="sp-select !w-auto !py-0.5 !px-1.5 mono text-[16px] md:text-[11px]"
            >
              {revisionsAsc.map((r) => (
                <option key={r.id} value={r.version}>
                  {isPhone ? `v${r.version}` : `v${r.version} (${r.authorLabel})`}
                </option>
              ))}
            </select>

            {diff && (
              <span className="mono text-[11px] font-semibold px-1.5 py-0.5 border border-[var(--border)] bg-[var(--bg)] inline-flex items-center gap-1.5">
                <span style={{ color: "var(--diff-add-border)" }}>+{diff.additions}</span>
                <span style={{ color: "var(--diff-del-border)" }}>−{diff.deletions}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onViewSnapshot(toVersion)}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
              title={`Preview v${toVersion} cleanly without markup`}
            >
              <Eye size={11} />
              <span>{isPhone ? `v${toVersion}` : `Snapshot v${toVersion}`}</span>
            </button>
            {toVersion !== artifact.latestVersion && (
              <button
                type="button"
                disabled={restoring}
                onClick={async () => {
                  setRestoring(true);
                  try {
                    await onRestoreVersion(toVersion);
                  } finally {
                    setRestoring(false);
                  }
                }}
                className="sp-btn sp-btn-solid !py-1 !px-2 !text-[11px]"
              >
                <RotateCcw size={11} />
                <span>{restoring ? "…" : `Restore v${toVersion}`}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="sp-btn sp-btn-ghost !py-1 !px-2 !text-[11px]"
              title="Close revision diff (Esc)"
              aria-label="Close diff"
            >
              <X size={12} />
              {!isPhone && <span>Done</span>}
            </button>
          </div>
        </div>

        {/* Row 2: Revision Caption + Scope Toggle + Hunk Stepper + Quip/Raw Toggle */}
        <div className="px-3 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="sp-seg">
              <button
                type="button"
                data-active={scope === "full"}
                onClick={() => setScope("full")}
                className="!py-0.5 !px-2 !text-[11px]"
              >
                Redline
              </button>
              <button
                type="button"
                data-active={scope === "changes"}
                onClick={() => setScope("changes")}
                className="!py-0.5 !px-2 !text-[11px]"
              >
                Changes only
              </button>
            </div>

            {supportsQuipMarkdown && (
              <div className="sp-seg">
                <button
                  type="button"
                  data-active={renderMode === "quip"}
                  onClick={() => setRenderMode("quip")}
                  className="!py-0.5 !px-2 !text-[11px] inline-flex items-center gap-1"
                  title="Quip-style formatted redline"
                >
                  <FileText size={10} />
                  {!isPhone && <span>Doc</span>}
                </button>
                <button
                  type="button"
                  data-active={renderMode === "raw"}
                  onClick={() => setRenderMode("raw")}
                  className="!py-0.5 !px-2 !text-[11px] inline-flex items-center gap-1"
                  title="Raw line-by-line source diff"
                >
                  <Code2 size={10} />
                  {!isPhone && <span>Raw</span>}
                </button>
              </div>
            )}

            {toRevisionMeta && !isPhone && (
              <span className="mono text-[11px] text-[var(--fg-muted)] truncate max-w-[340px]">
                v{toRevisionMeta.version} · {toRevisionMeta.authorLabel} ·{" "}
                {formatRelativeTime(toRevisionMeta.createdAt)}
                {toRevisionMeta.message ? ` — ${toRevisionMeta.message}` : ""}
              </span>
            )}
          </div>

          {/* Change Hunk Stepper */}
          <div className="flex items-center gap-1 shrink-0">
            <span className="mono text-[11px] text-[var(--fg-muted)] mr-1">
              {changeCount === 0
                ? "No changes"
                : `${Math.min(activeHunk + 1, changeCount)} / ${changeCount} ${
                    changeCount === 1 ? "change" : "changes"
                  }`}
            </span>
            <button
              type="button"
              disabled={changeCount === 0}
              onClick={() => jumpToHunk(activeHunk - 1)}
              className="sp-btn sp-btn-ghost !p-1"
              title="Previous change (k)"
              aria-label="Previous change"
            >
              <ArrowUp size={12} />
            </button>
            <button
              type="button"
              disabled={changeCount === 0}
              onClick={() => jumpToHunk(activeHunk + 1)}
              className="sp-btn sp-btn-ghost !p-1"
              title="Next change (j)"
              aria-label="Next change"
            >
              <ArrowDown size={12} />
            </button>
          </div>
        </div>

        {/* Row 3: Multi-File Picker (when more than 1 file changed) */}
        {changedFiles.length > 1 && (
          <div className="px-3 py-1 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center gap-1.5 overflow-x-auto">
            {changedFiles.map((f) => {
              const active = activeFile?.path === f.path;
              return (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setActiveFilePath(f.path)}
                  className={`px-2 py-0.5 border mono text-[11px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 ${
                    active
                      ? "border-[var(--fg)] bg-[var(--bg)] text-[var(--fg)] font-semibold"
                      : "border-[var(--border)] text-[var(--fg-muted)] hover:text-[var(--fg)]"
                  }`}
                >
                  <span>{f.path}</span>
                  <span style={{ color: "var(--diff-add-border)" }}>+{f.additions}</span>
                  <span style={{ color: "var(--diff-del-border)" }}>−{f.deletions}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Redline Document Scroll Surface */}
      <div
        {...stage}
        ref={scrollerRef}
        tabIndex={-1}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden bg-[var(--bg)] outline-none"
      >
        {loading ? (
          <div className="p-10 text-center mono text-xs text-[var(--fg-muted)]">
            Computing diff…
          </div>
        ) : error ? (
          <div className="p-8 text-center mono text-xs text-[var(--danger)]">{error}</div>
        ) : !activeFile || changedFiles.length === 0 ? (
          <div className="max-w-lg mx-auto px-6 py-16 text-center flex flex-col items-center gap-2">
            <div className="text-[14px] font-semibold">
              No differences between v{fromVersion} and v{toVersion}
            </div>
            <p className="text-[12px] text-[var(--fg-muted)] m-0">
              Pick a different revision pair above to inspect earlier edits.
            </p>
          </div>
        ) : isBinaryActive && activeFile ? (
          <div className="max-w-xl mx-auto px-6 py-16">
            <div className="border border-[var(--border)] bg-[var(--bg-subtle)] p-6 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="mono text-[12px] font-semibold break-all">{activeFile.path}</span>
                <span
                  className="mono text-[11px] uppercase px-1.5 py-0.5 border border-[var(--border)] bg-[var(--bg)] shrink-0"
                  style={{
                    color:
                      activeFile.status === "deleted"
                        ? "var(--diff-del-border)"
                        : activeFile.status === "added"
                          ? "var(--diff-add-border)"
                          : "var(--diff-mod-border)",
                  }}
                >
                  Binary {activeFile.status}
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--fg-muted)] m-0 leading-relaxed">
                Binary file contents are hidden from inline text redlines.
              </p>
            </div>
          </div>
        ) : supportsQuipMarkdown && renderMode === "quip" ? (
          <article className="max-w-[820px] mx-auto px-4 sm:px-8 py-6 pb-20 sp-diff-prose">
            {/* Compact Legend */}
            <div className="mb-5 pb-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center gap-x-4 gap-y-1.5 mono text-[11px] text-[var(--fg-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <del className="sp-diff-del">removed text</del>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ins className="sp-diff-ins">added text</ins>
              </span>
              {toRevisionMeta && isPhone && (
                <span className="w-full text-[11px]">
                  v{toRevisionMeta.version} · {toRevisionMeta.authorLabel} ·{" "}
                  {formatRelativeTime(toRevisionMeta.createdAt)}
                  {toRevisionMeta.message ? ` — ${toRevisionMeta.message}` : ""}
                </span>
              )}
            </div>

            {drawnSections.map((sec) => {
              if (sec.kind === "collapsed") {
                return (
                  <button
                    key={`col-${sec.startIdx}`}
                    type="button"
                    onClick={() =>
                      setExpandedBlocks((prev) => {
                        const next = new Set(prev);
                        next.add(sec.startIdx);
                        return next;
                      })
                    }
                    className="w-full my-3 py-1.5 px-3 border border-dashed border-[var(--border)] bg-[var(--bg-subtle)]/70 hover:border-[var(--fg)] mono text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg)] text-center cursor-pointer"
                  >
                    ⋯ {sec.rows.length} unchanged {sec.rows.length === 1 ? "line" : "lines"} — click
                    to expand ⋯
                  </button>
                );
              }

              const isNavigable = sec.hunkIndex !== undefined;
              const isActive = isNavigable && sec.hunkIndex === activeHunk;

              return (
                <div
                  key={`sec-${sec.startIdx}`}
                  ref={
                    isNavigable
                      ? (el) => {
                          if (el) hunkRefs.current.set(sec.hunkIndex!, el);
                          else hunkRefs.current.delete(sec.hunkIndex!);
                        }
                      : undefined
                  }
                  data-diff-hunk={isNavigable ? sec.hunkIndex : undefined}
                  className={isActive ? "sp-diff-hunk-active my-1" : undefined}
                >
                  {renderMarkdownSectionRows(sec.rows, sec.startIdx)}
                </div>
              );
            })}
            {moreLines}
          </article>
        ) : (
          <div className="max-w-5xl mx-auto px-2 sm:px-6 py-4 pb-20">
            <div className="border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
              <div className="px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-subtle)] flex items-center justify-between mono text-[11px]">
                <span className="font-semibold truncate">{activeFile.path}</span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="uppercase text-[11px] text-[var(--fg-muted)]">
                    {activeFile.status}
                  </span>
                  <span style={{ color: "var(--diff-add-border)" }}>+{activeFile.additions}</span>
                  <span style={{ color: "var(--diff-del-border)" }}>−{activeFile.deletions}</span>
                </span>
              </div>

              {drawnSections.map((sec) => {
                if (sec.kind === "collapsed") {
                  return (
                    <button
                      key={`col-${sec.startIdx}`}
                      type="button"
                      onClick={() =>
                        setExpandedBlocks((prev) => {
                          const next = new Set(prev);
                          next.add(sec.startIdx);
                          return next;
                        })
                      }
                      className="w-full py-1.5 px-3 border-b border-[var(--border)] bg-[var(--bg-subtle)] hover:bg-[var(--bg)] mono text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg)] text-center cursor-pointer"
                    >
                      ⋯ {sec.rows.length} unchanged {sec.rows.length === 1 ? "line" : "lines"} —
                      click to expand ⋯
                    </button>
                  );
                }

                const isNavigable = sec.hunkIndex !== undefined;
                const isActive = isNavigable && sec.hunkIndex === activeHunk;

                return (
                  <div
                    key={`sec-${sec.startIdx}`}
                    ref={
                      isNavigable
                        ? (el) => {
                            if (el) hunkRefs.current.set(sec.hunkIndex!, el);
                            else hunkRefs.current.delete(sec.hunkIndex!);
                          }
                        : undefined
                    }
                    data-diff-hunk={isNavigable ? sec.hunkIndex : undefined}
                    className={isActive ? "ring-1 ring-inset ring-[var(--fg)]" : undefined}
                  >
                    {sec.rows.map((row, idx) => renderCodeRow(row, sec.startIdx + idx))}
                  </div>
                );
              })}
            </div>
            {moreLines}
          </div>
        )}
      </div>
    </div>
  );
};
