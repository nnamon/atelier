import { quoteInContext } from "./comments.js";
import type { AnnotationThread } from "./schemas.js";
import { unifiedDiff, type VersionDiff } from "./diff.js";
import { firstLines } from "./text.js";

/** People's edits are usually short. A page they pasted would fill the context of the agent that reads this. */
export const MAX_FEEDBACK_DIFF_CHARS = 20_000;

export interface FormatFeedbackOptions {
  artifactId: string;
  slug: string;
  title: string;
  version: number;
  studioUrl?: string;
  summary?: string | null;
  annotations: AnnotationThread[];
  /** What people changed since an agent last wrote. */
  edits?: VersionDiff | null;
}

/** Keeps all lines of a text in the list it belongs to. */
const indented = (text: string, spaces: number) => text.replace(/\n(?=.)/g, `\n${" ".repeat(spaces)}`);

export function formatFeedbackPrompt(opts: FormatFeedbackOptions): string {
  const lines: string[] = [];
  lines.push(`# Navuln Atelier Feedback — ${opts.title}`);
  lines.push(
    `- **Artifact:** \`${opts.artifactId}\` (\`${opts.slug}\`, v${opts.version})${opts.studioUrl ? ` — ${opts.studioUrl}` : ""}`
  );
  if (opts.summary?.trim()) {
    lines.push("");
    lines.push(`## Summary`);
    lines.push(opts.summary.trim());
  }

  const openAnnotations = opts.annotations.filter((a) => a.status === "open");
  if (openAnnotations.length > 0) {
    lines.push("");
    lines.push(`## Open Comments & Pinned Annotations (${openAnnotations.length})`);
    openAnnotations.forEach((a, idx) => {
      const anchorBits: string[] = [];
      if (a.anchor.type !== "general") anchorBits.push(a.anchor.type);
      if (a.anchor.selector) anchorBits.push(`\`${a.anchor.selector}\``);
      if (a.anchor.filePath) {
        anchorBits.push(`\`${a.anchor.filePath}${a.anchor.line ? `:${a.anchor.line}` : ""}\``);
      }
      if (a.anchor.slideIndex !== undefined) anchorBits.push(`slide ${a.anchor.slideIndex + 1}`);
      const isAboutPlace = a.anchor.type === "point" || !a.anchor.quote;
      if (isAboutPlace && a.anchor.xPct !== undefined && a.anchor.yPct !== undefined) {
        anchorBits.push(`(${Math.round(a.anchor.xPct)}%, ${Math.round(a.anchor.yPct)}%)`);
      }
      const header = anchorBits.length > 0 ? ` [${anchorBits.join(" · ")}]` : "";
      lines.push(`${idx + 1}. **${a.authorLabel}**${header} (\`${a.id}\`)`);
      if (a.anchor.quote) {
        lines.push(`   > ${a.anchor.quote.replace(/\n/g, " ")}`);
        const context = quoteInContext(a.anchor);
        if (context) lines.push(`   (in “${context}”)`);
        if (a.quoteNote) lines.push(`   (${a.quoteNote})`);
      }
      lines.push(`   ${indented(a.body, 3)}`);
      for (const reply of a.replies) {
        lines.push(`   - **${reply.authorLabel}** (${reply.authorType}): ${indented(reply.body, 5)}`);
      }
    });
  }

  const { fromVersion, diff } = opts.edits ?? {};
  const hasEdits = diff !== undefined && diff.files.length > 0;
  if (hasEdits) {
    const { additions, deletions, files } = diff;
    const unified = unifiedDiff(files);
    const shown = firstLines(unified, MAX_FEEDBACK_DIFF_CHARS);
    const count = `${files.length} file${files.length === 1 ? "" : "s"}`;
    lines.push("");
    lines.push(`## Direct Human Edits since v${fromVersion} (+${additions} -${deletions} in ${count})`);
    lines.push("```diff");
    lines.push(shown);
    lines.push("```");
    if (shown.length < unified.length) {
      lines.push(`_${unified.length - shown.length} more characters truncated. Call \`get_diff\` with \`filePath\` to inspect a single file._`);
    }
  }

  if (openAnnotations.length === 0 && !hasEdits && !opts.summary?.trim()) {
    lines.push("");
    lines.push("_No open comments or direct edits recorded yet._");
  }

  lines.push("");
  lines.push(
    "_Use Atelier MCP (`patch_artifact` / `update_artifact`, `reply_annotation`, `resolve_annotation`) to apply changes and reply to comment threads._"
  );

  return lines.join("\n");
}
