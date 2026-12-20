import type { AnnotationThread } from "./schemas.js";
import type { TreeDiff } from "./diff.js";

export interface FormatFeedbackOptions {
  artifactId: string;
  slug: string;
  title: string;
  version: number;
  studioUrl?: string;
  summary?: string | null;
  annotations: AnnotationThread[];
  diff?: TreeDiff | null;
}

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
      if (a.anchor.xPct !== undefined && a.anchor.yPct !== undefined) {
        anchorBits.push(`(${Math.round(a.anchor.xPct)}%, ${Math.round(a.anchor.yPct)}%)`);
      }
      const header = anchorBits.length > 0 ? ` [${anchorBits.join(" · ")}]` : "";
      lines.push(`${idx + 1}. **${a.authorLabel}**${header} (\`${a.id}\`)`);
      if (a.anchor.quote) {
        lines.push(`   > ${a.anchor.quote.replace(/\n/g, " ")}`);
      }
      lines.push(`   ${a.body}`);
      for (const reply of a.replies) {
        lines.push(`   - **${reply.authorLabel}** (${reply.authorType}): ${reply.body}`);
      }
    });
  }

  if (opts.diff && opts.diff.files.length > 0) {
    lines.push("");
    lines.push(
      `## Direct Human Edits (+${opts.diff.additions} -${opts.diff.deletions} across ${opts.diff.files.length} file${opts.diff.files.length === 1 ? "" : "s"})`
    );
    lines.push("```diff");
    lines.push(opts.diff.unified);
    lines.push("```");
  }

  if (openAnnotations.length === 0 && (!opts.diff || opts.diff.files.length === 0) && !opts.summary?.trim()) {
    lines.push("");
    lines.push("_No open comments or direct edits recorded yet._");
  }

  lines.push("");
  lines.push(
    "_Use Atelier MCP (`patch_artifact` / `update_artifact`, `reply_annotation`, `resolve_annotation`) to apply changes and reply to comment threads._"
  );

  return lines.join("\n");
}
