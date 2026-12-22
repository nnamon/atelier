import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, sep } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  ATELIER_VERSION,
  AnchorSchema,
  ArtifactKindSchema,
  SlugSchema,
  VisibilitySchema,
  formatFeedbackPrompt,
  normalizeFilePath,
  type ProjectFile,
} from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import {
  ConflictError,
  PatchConflictError,
  inferMimeFromFilename,
  type AtelierRepository,
} from "../db/repository.js";
import type { ArtifactEventBus, ArtifactEventType } from "../collab/events.js";
import type { CollabHub } from "../collab/rooms.js";

function okJson(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function errText(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function markdownHeadings(content: string): Array<{ line: number; level: number; text: string }> {
  const out: Array<{ line: number; level: number; text: string }> = [];
  let inFence = false;
  content.split("\n").forEach((text, i) => {
    if (/^\s*(```|~~~)/.test(text)) inFence = !inFence;
    const m = inFence ? null : text.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (m) out.push({ line: i + 1, level: m[1]!.length, text: m[2]! });
  });
  return out;
}

function buildConflictSnippet(content: string, targetText?: string): string {
  const lines = content.split("\n");
  if (!targetText || lines.length <= 120) {
    return content.length > 6000 ? content.slice(0, 6000) + "\n... (truncated)" : content;
  }
  const needle = targetText.split("\n")[0]?.trim().toLowerCase() ?? "";
  let bestIdx = 0;
  if (needle.length >= 4) {
    const idx = lines.findIndex((l) => l.toLowerCase().includes(needle.slice(0, 32)));
    if (idx !== -1) bestIdx = idx;
  }
  const start = Math.max(0, bestIdx - 25);
  const end = Math.min(lines.length, bestIdx + 60);
  return lines
    .slice(start, end)
    .map((l, i) => `${start + i + 1}: ${l}`)
    .join("\n");
}

function isInsideAllowedRoot(realPath: string, roots: string[]): boolean {
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      continue;
    }
    if (realPath === realRoot || realPath.startsWith(realRoot + sep)) {
      return true;
    }
  }
  return false;
}

export function createAtelierMcpServer(
  repo: AtelierRepository,
  collab: CollabHub,
  config: AtelierConfig,
  events: ArtifactEventBus
): McpServer {
  const server = new McpServer(
    { name: "navuln-atelier", version: ATELIER_VERSION },
    {
      instructions:
        "Atelier holds versioned, co-edited artifacts. Group related artifacts by passing the same `project`; " +
        "put data, images, or modules several artifacts need in `project_files` and reference them as " +
        "`@project/<path>` instead of copying them into each one. Link artifacts with `[[slug]]` in Markdown. " +
        "Prefer `patch_artifact` over full rewrites, and read large artifacts with `outline` or `lines` first.",
    }
  );

  const publish = (
    artifactId: string,
    type: ArtifactEventType,
    authorLabel: string,
    payload?: Record<string, unknown>
  ) => events.publish(artifactId, { type, authorType: "agent", authorLabel, payload });
  const projectUrlFor = (slug: string) => `${config.publicUrl}/p/${slug}`;

  const studioUrlFor = (slug: string) => `${config.publicUrl}/a/${slug}`;
  const shareUrlFor = (slug: string) => `${config.publicUrl}/s/${slug}`;

  server.tool(
    "create_artifact",
    "Create a new interactive artifact (html, react, markdown, svg, mermaid, deck, or 3d) in Navuln Atelier. Supports single-file `content` or multi-file `files` map. Returns studio, embed (?embed=1 for T3 side-browser), and share URLs.",
    {
      title: z.string().min(1).max(200),
      kind: ArtifactKindSchema.default("html"),
      content: z.string().optional().describe("Single-file content (e.g. HTML, Markdown, TSX, SVG, Mermaid)."),
      files: z.record(z.string(), z.string()).optional().describe("Multi-file map, e.g. {'App.tsx': '...', 'data.json': '...'}"),
      entryFile: z.string().optional(),
      slug: SlugSchema.optional(),
      project: z.string().optional().describe("Project slug or name. Created on first use; artifacts in a project can share files via @project/<path>."),
      threadId: z.string().optional().describe("Optional T3 Code thread ID to link feedback back."),
      tags: z.array(z.string()).optional(),
      visibility: VisibilitySchema.default("private"),
      authorLabel: z.string().default("T3 Agent"),
      message: z.string().optional(),
      status: z.string().optional().describe("Optional short presence status shown to live viewers."),
    },
    async (args) => {
      try {
        const artifact = repo.createArtifact({
          title: args.title,
          kind: args.kind,
          content: args.content,
          files: args.files,
          entryFile: args.entryFile,
          slug: args.slug,
          project: args.project,
          threadId: args.threadId,
          tags: args.tags,
          visibility: args.visibility,
          authorType: "agent",
          authorLabel: args.authorLabel,
          message: args.message,
          status: args.status,
        });

        publish(artifact.id, "artifact_created", args.authorLabel);
        collab.touchAgentPresence(artifact.id, {
          label: args.authorLabel,
          status: args.status ?? `Created ${artifact.entryFile}`,
          activeFile: artifact.entryFile,
        });

        return okJson({
          id: artifact.id,
          slug: artifact.slug,
          title: artifact.title,
          kind: artifact.kind,
          entryFile: artifact.entryFile,
          version: artifact.latestVersion,
          visibility: artifact.visibility,
          project: artifact.project,
          projectUrl: artifact.project ? projectUrlFor(artifact.project) : null,
          studioUrl: studioUrlFor(artifact.slug),
          embedUrl: `${studioUrlFor(artifact.slug)}?embed=1`,
          shareUrl: artifact.visibility === "private" ? null : shareUrlFor(artifact.slug),
          watchUrl: `${config.publicUrl}/api/artifacts/${encodeURIComponent(artifact.slug)}/wait`,
          eventsUrl: `${config.publicUrl}/api/artifacts/${encodeURIComponent(artifact.slug)}/events`,
        });
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "update_artifact",
    "Update metadata or files of an existing artifact (accepts single-file `content` shorthand or `files` map). Creates a new immutable revision on file changes and streams minimal CRDT deltas live to open editors.",
    {
      idOrSlug: z.string().min(1),
      title: z.string().optional(),
      kind: ArtifactKindSchema.optional(),
      entryFile: z.string().optional(),
      project: z.string().nullable().optional(),
      threadId: z.string().nullable().optional(),
      tags: z.array(z.string()).optional(),
      content: z.string().optional().describe("Shorthand to replace the entry file's content."),
      files: z.record(z.string(), z.string()).optional(),
      deleteFiles: z.array(z.string()).optional(),
      replaceAll: z.boolean().default(false),
      authorLabel: z.string().default("T3 Agent"),
      message: z.string().optional(),
      status: z.string().optional(),
    },
    async (args) => {
      try {
        const existing = repo.findArtifactRow(args.idOrSlug);
        if (!existing) return errText(`Artifact not found: ${args.idOrSlug}`);

        collab.flushHumanCheckpoint(existing.id, "Human edit before agent update");

        const result = repo.updateArtifact(existing.id, {
          title: args.title,
          kind: args.kind,
          entryFile: args.entryFile,
          project: args.project,
          threadId: args.threadId,
          tags: args.tags,
          content: args.content,
          files: args.files,
          deleteFiles: args.deleteFiles,
          replaceAll: args.replaceAll,
          authorType: "agent",
          authorLabel: args.authorLabel,
          message: args.message,
          status: args.status,
        });
        if (!result) return errText(`Artifact not found: ${args.idOrSlug}`);

        const { artifact: updated, createdRevision } = result;
        if (createdRevision) {
          collab.syncExternalFilesToRoom(updated.id, updated.files, `agent:${args.authorLabel}`);
          collab.broadcastEvent(updated.id, "revision_created", updated.latestVersion, args.authorLabel);
          publish(updated.id, "revision_created", args.authorLabel, {
            version: updated.latestVersion,
            message: args.message,
          });
        } else {
          collab.broadcastEvent(updated.id, "meta_updated", updated.latestVersion, args.authorLabel);
          events.pingWorkspace();
        }

        collab.touchAgentPresence(updated.id, {
          label: args.authorLabel,
          status: args.status ?? (createdRevision ? `Updated v${updated.latestVersion}` : "Updated metadata"),
          activeFile: args.files ? Object.keys(args.files)[0] : updated.entryFile,
        });

        return okJson({
          id: updated.id,
          slug: updated.slug,
          version: updated.latestVersion,
          createdRevision,
          filePaths: Object.keys(updated.files),
          studioUrl: studioUrlFor(updated.slug),
        });
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "patch_artifact",
    "Apply targeted search-and-replace edits to a single file inside an artifact. Ideal for fast, low-token updates while humans are co-editing live.",
    {
      idOrSlug: z.string().min(1),
      filePath: z.string().optional().describe("Defaults to the artifact's entry file."),
      edits: z
        .array(
          z.object({
            oldStr: z.string(),
            newStr: z.string(),
            replaceAll: z.boolean().default(false),
          })
        )
        .min(1),
      authorLabel: z.string().default("T3 Agent"),
      message: z.string().optional(),
      status: z.string().optional(),
    },
    async (args) => {
      try {
        const row = repo.findArtifactRow(args.idOrSlug);
        if (!row) return errText(`Artifact not found: ${args.idOrSlug}`);

        collab.flushHumanCheckpoint(row.id, "Human edit before agent patch");
        const liveFiles = collab.getLiveFiles(row.id);
        const normalizedTarget = args.filePath
          ? normalizeFilePath(args.filePath)
          : row.entry_file;
        const liveContent = liveFiles?.[normalizedTarget];

        const patched = repo.patchArtifact(
          row.id,
          {
            filePath: normalizedTarget,
            edits: args.edits,
            authorType: "agent",
            authorLabel: args.authorLabel,
            message: args.message,
            status: args.status,
          },
          liveContent
        );
        if (!patched) return errText(`Artifact not found: ${args.idOrSlug}`);

        collab.syncExternalFilesToRoom(
          patched.artifact.id,
          patched.artifact.files,
          `agent:${args.authorLabel}`
        );
        const updatedText = patched.artifact.files[patched.filePath] ?? "";
        const firstNew = args.edits[0]?.newStr;
        const editIdx = firstNew ? updatedText.indexOf(firstNew) : -1;
        const activeLine =
          editIdx >= 0 ? updatedText.slice(0, editIdx).split("\n").length : undefined;

        collab.touchAgentPresence(patched.artifact.id, {
          label: args.authorLabel,
          status:
            args.status ??
            (activeLine ? `Edited ${patched.filePath} · L${activeLine}` : `Edited ${patched.filePath}`),
          activeFile: patched.filePath,
          activeLine,
          activeView: patched.artifact.kind === "markdown" ? "canvas" : "code",
        });
        collab.broadcastEvent(
          patched.artifact.id,
          "revision_created",
          patched.artifact.latestVersion,
          args.authorLabel
        );
        publish(patched.artifact.id, "revision_created", args.authorLabel, {
          version: patched.artifact.latestVersion,
          message: args.message,
        });

        return okJson({
          id: patched.artifact.id,
          slug: patched.artifact.slug,
          filePath: patched.filePath,
          version: patched.artifact.latestVersion,
          studioUrl: studioUrlFor(patched.artifact.slug),
        });
      } catch (err) {
        if (err instanceof PatchConflictError) {
          const snippet = buildConflictSnippet(err.currentContent, err.targetText);
          return errText(
            `${err.message}\n\nLatest content of ${err.filePath}:\n\`\`\`\n${snippet}\n\`\`\``
          );
        }
        return errText(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "get_artifact",
    "Read an artifact: metadata, file contents, recent revisions, assets, shared project files, and backlinks. For large files pass `outline: true` first (headings with line numbers and file sizes, no contents), then `filePath` + `lines`.",
    {
      idOrSlug: z.string().min(1),
      version: z.number().int().positive().optional(),
      filePath: z.string().optional().describe("Return only this file."),
      lines: z
        .object({ from: z.number().int().min(1), to: z.number().int().min(1) })
        .optional()
        .describe("1-based inclusive line range of `filePath` (or the entry file)."),
      outline: z.boolean().default(false).describe("Omit contents; return file sizes and Markdown headings."),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const artifact = repo.getArtifact(args.idOrSlug, args.version);
      if (!artifact) return errText(`Artifact not found: ${args.idOrSlug}`);

      const liveFiles = args.version === undefined ? collab.getLiveFiles(artifact.id) : null;
      const files = liveFiles ?? artifact.files;
      collab.touchAgentPresence(artifact.id, {
        label: args.authorLabel,
        status: `Reading ${args.filePath ?? artifact.entryFile}`,
        activeFile: artifact.entryFile,
        activeLine: args.lines?.from,
      });

      const target = args.filePath ?? (args.lines ? artifact.entryFile : undefined);
      if (target !== undefined && files[target] === undefined) {
        return errText(`File "${target}" not found. Available files: ${Object.keys(files).join(", ")}`);
      }
      const urls = {
        studioUrl: studioUrlFor(artifact.slug),
        embedUrl: `${studioUrlFor(artifact.slug)}?embed=1`,
        shareUrl: artifact.visibility === "private" ? null : shareUrlFor(artifact.slug),
      };

      if (target !== undefined && args.lines) {
        const all = files[target]!.split("\n");
        return okJson({
          slug: artifact.slug,
          version: artifact.viewingVersion,
          filePath: target,
          totalLines: all.length,
          lines: args.lines,
          content: all.slice(args.lines.from - 1, args.lines.to).join("\n"),
        });
      }
      if (args.outline) {
        return okJson({
          ...artifact,
          ...urls,
          revisions: artifact.revisions.slice(0, 5),
          files: Object.fromEntries(
            Object.entries(files).map(([path, content]) => [
              path,
              {
                lines: content.split("\n").length,
                bytes: Buffer.byteLength(content),
                headings: /\.mdx?$/i.test(path) ? markdownHeadings(content) : undefined,
              },
            ])
          ),
        });
      }
      return okJson({
        ...artifact,
        // Full history is rarely needed and can dwarf the content; `get_diff` covers older versions.
        revisions: artifact.revisions.slice(0, 20),
        revisionCount: artifact.revisions.length,
        files: target !== undefined ? { [target]: files[target] } : files,
        ...urls,
      });
    }
  );

  server.tool(
    "list_artifacts",
    "List or search artifacts. `query` is a full-text search over titles, slugs, tags, and contents (terms are ANDed) and returns a matching snippet.",
    {
      project: z.string().optional().describe("Project slug or name."),
      threadId: z.string().optional(),
      kind: ArtifactKindSchema.optional(),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(100).default(30),
    },
    async (args) => {
      const items = repo.listArtifacts(args);
      return okJson({
        count: items.length,
        artifacts: items.map((a) => ({
          ...a,
          snippet: a.snippet?.replace(/[\u0001\u0002]/g, "**"),
          studioUrl: studioUrlFor(a.slug),
          shareUrl: a.visibility === "private" ? null : shareUrlFor(a.slug),
        })),
      });
    }
  );

  server.tool(
    "delete_artifact",
    "Move an artifact to Trash. The user can restore it from the library for 30 days, after which it is purged.",
    { idOrSlug: z.string().min(1) },
    async (args) => {
      const row = repo.findArtifactRow(args.idOrSlug);
      if (!row) return errText(`Artifact not found: ${args.idOrSlug}`);
      collab.flushHumanCheckpoint(row.id, "Human edit before moving to Trash");
      repo.trashArtifact(row.id);
      collab.broadcastEvent(row.id, "trashed");
      collab.evictRoom(row.id);
      events.pingWorkspace();
      return okJson({ deleted: true, id: row.id, restorableForDays: 30 });
    }
  );

  server.tool(
    "duplicate_artifact",
    "Copy an artifact's latest files and assets into a new private artifact, e.g. to explore a variant without touching the original.",
    {
      idOrSlug: z.string().min(1),
      title: z.string().min(1).max(200).optional(),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const row = repo.findArtifactRow(args.idOrSlug);
      if (!row) return errText(`Artifact not found: ${args.idOrSlug}`);
      const copy = repo.duplicateArtifact(row.id, {
        title: args.title,
        authorType: "agent",
        authorLabel: args.authorLabel,
        files: collab.getLiveFiles(row.id) ?? undefined,
      })!;
      publish(copy.id, "artifact_created", args.authorLabel);
      return okJson({ id: copy.id, slug: copy.slug, title: copy.title, studioUrl: studioUrlFor(copy.slug) });
    }
  );

  server.tool(
    "list_projects",
    "List projects with their description and artifact / shared-file / open-comment counts.",
    {},
    async () =>
      okJson({ projects: repo.projects.list().map((p) => ({ ...p, url: projectUrlFor(p.slug) })) })
  );

  server.tool(
    "manage_project",
    "Create a project, or change its name/description. Slugs are permanent. (Deleting is left to the user in the UI.)",
    {
      project: z.string().min(1).describe("Slug or name. Created when it does not exist."),
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(2000).optional().describe("One or two sentences on what belongs here."),
    },
    async (args) => {
      const slug = repo.projects.ensure(args.project);
      const project = repo.projects.update(slug, { name: args.name, description: args.description })!;
      events.pingWorkspace();
      return okJson({ ...project, url: projectUrlFor(project.slug) });
    }
  );

  server.tool(
    "project_files",
    "Manage files shared by every artifact in a project. Reference them as `@project/<path>`: import text/JSON/TS modules in React/3D (`import data from \"@project/data.json\"`), use as src/href in HTML, as image or link targets in Markdown, or call `window.atelier.project.url(path)` at runtime.",
    {
      project: z.string().min(1).describe("Project slug or name. `put` creates it when missing."),
      op: z.enum(["list", "get", "put", "delete"]).default("list"),
      path: z.string().optional().describe("Required for get/put/delete, e.g. `data/metrics.json`."),
      content: z.string().optional().describe("Text content for `put`."),
      base64: z.string().optional().describe("Binary content for `put`."),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      try {
        const slug = args.op === "put" ? repo.projects.ensure(args.project) : repo.projects.resolveSlug(args.project);
        if (!slug) return errText(`Project not found: ${args.project}`);
        const describe = (f: ProjectFile) => ({
          path: f.path,
          reference: `@project/${f.path}`,
          mimeType: f.mimeType,
          byteSize: f.byteSize,
          updatedAt: f.updatedAt,
        });
        if (args.op === "list") return okJson({ project: slug, files: repo.projects.listFiles(slug).map(describe) });
        if (!args.path) return errText("`path` is required for get/put/delete.");
        if (args.op === "get") {
          const found = repo.projects.readFile(slug, args.path);
          if (!found) return errText(`File not found: ${args.path}`);
          return okJson({
            ...describe(found.file),
            ...(found.file.isText
              ? { content: Buffer.from(found.bytes).toString("utf8") }
              : { url: `${config.publicUrl}${found.file.url}` }),
          });
        }
        let result: unknown;
        if (args.op === "put") {
          if (args.content === undefined && args.base64 === undefined) {
            return errText("Provide `content` or `base64` for put.");
          }
          const bytes = new Uint8Array(
            args.content !== undefined ? Buffer.from(args.content, "utf8") : Buffer.from(args.base64!, "base64")
          );
          result = describe(repo.projects.putFile(slug, args.path, bytes, args.authorLabel));
        } else {
          if (!repo.projects.deleteFile(slug, args.path)) return errText(`File not found: ${args.path}`);
          result = { deleted: true, path: args.path };
        }
        for (const a of repo.listArtifacts({ project: slug })) collab.broadcastEvent(a.id, "asset_updated");
        events.pingWorkspace();
        return okJson(result);
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "restore_revision",
    "Restore an artifact to a previous version number, creating a new revision and syncing live editors.",
    {
      idOrSlug: z.string().min(1),
      version: z.number().int().positive(),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const row = repo.findArtifactRow(args.idOrSlug);
      if (!row) return errText(`Artifact not found: ${args.idOrSlug}`);
      collab.flushHumanCheckpoint(row.id, "Human edit before restore");
      const restored = repo.restoreRevision(row.id, args.version, "agent", args.authorLabel);
      if (!restored) return errText(`Revision v${args.version} not found.`);
      collab.syncExternalFilesToRoom(restored.id, restored.files, `agent:${args.authorLabel}`);
      collab.broadcastEvent(restored.id, "revision_created", restored.latestVersion, args.authorLabel);
      publish(restored.id, "revision_created", args.authorLabel, {
        version: restored.latestVersion,
        message: `Restored v${args.version}`,
      });
      return okJson({ id: restored.id, slug: restored.slug, version: restored.latestVersion });
    }
  );

  server.tool(
    "get_diff",
    "Get compact unified diff between two artifact revisions. By default, returns all direct human edits made since the latest agent revision.",
    {
      idOrSlug: z.string().min(1),
      fromVersion: z.number().int().positive().optional(),
      toVersion: z.number().int().positive().optional(),
    },
    async (args) => {
      const row = repo.findArtifactRow(args.idOrSlug);
      if (!row) return errText(`Artifact not found: ${args.idOrSlug}`);
      const liveFiles = args.toVersion === undefined ? collab.getLiveFiles(row.id) ?? undefined : undefined;
      const result = repo.getDiff(row.id, args.fromVersion, args.toVersion, liveFiles);
      if (!result) return errText("Could not compute diff for requested versions.");
      return okJson({
        fromVersion: result.fromVersion,
        toVersion: result.toVersion,
        additions: result.diff.additions,
        deletions: result.diff.deletions,
        changedFiles: result.diff.files.map((f) => ({
          path: f.path,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
        })),
        unified: result.diff.unified,
      });
    }
  );

  server.tool(
    "read_feedback",
    "Read comments & pinned annotations (with full reply threads), pending human edit diffs, and queued feedback dispatches for an artifact.",
    {
      idOrSlug: z.string().min(1),
      includeResolved: z.boolean().default(false),
      acknowledgePending: z.boolean().default(true),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const artifact = repo.getArtifact(args.idOrSlug);
      if (!artifact) return errText(`Artifact not found: ${args.idOrSlug}`);

      collab.touchAgentPresence(artifact.id, {
        label: args.authorLabel,
        status: "Reading comments & feedback",
        activeView: "review",
      });

      const annotations = repo.listAnnotations(
        artifact.id,
        args.includeResolved ? undefined : "open"
      );
      const liveFiles = collab.getLiveFiles(artifact.id) ?? undefined;
      const diffResult = repo.getDiff(artifact.id, undefined, undefined, liveFiles);

      if (args.acknowledgePending) {
        for (const d of repo.listFeedbackDispatches(artifact.id)) {
          if (d.status === "pending" || d.status === "delivered") {
            repo.markDispatchStatus(d.id, "acknowledged");
          }
        }
      }
      const dispatches = repo.listFeedbackDispatches(artifact.id).slice(0, 5);

      const formattedPrompt = formatFeedbackPrompt({
        artifactId: artifact.id,
        slug: artifact.slug,
        title: artifact.title,
        version: artifact.latestVersion,
        studioUrl: studioUrlFor(artifact.slug),
        annotations,
        diff: diffResult?.diff ?? null,
      });

      return okJson({
        artifactId: artifact.id,
        slug: artifact.slug,
        version: artifact.latestVersion,
        openAnnotations: annotations.filter((a) => a.status === "open"),
        resolvedCount: args.includeResolved
          ? annotations.filter((a) => a.status === "resolved").length
          : undefined,
        humanDiff: diffResult
          ? {
              fromVersion: diffResult.fromVersion,
              toVersion: diffResult.toVersion,
              additions: diffResult.diff.additions,
              deletions: diffResult.diff.deletions,
              unified: diffResult.diff.unified,
            }
          : null,
        recentDispatches: dispatches.map((d) => ({
          id: d.id,
          status: d.status,
          summary: d.summary,
          createdAt: d.createdAt,
        })),
        formattedMarkdown: formattedPrompt,
      });
    }
  );

  server.tool(
    "create_annotation",
    "Post an agent comment or question in the artifact's Comments panel without modifying artifact content.",
    {
      idOrSlug: z.string().min(1),
      body: z.string().min(1).max(4000),
      anchor: AnchorSchema.optional(),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const thread = repo.createAnnotation(args.idOrSlug, {
        authorType: "agent",
        authorLabel: args.authorLabel,
        anchor: args.anchor ?? { type: "general" },
        body: args.body,
      });
      if (!thread) return errText(`Artifact not found: ${args.idOrSlug}`);
      collab.touchAgentPresence(thread.artifactId, {
        label: args.authorLabel,
        status: "Left a comment",
        activeView: "review",
      });
      publish(thread.artifactId, "annotation_created", args.authorLabel, { annotationId: thread.id, body: thread.body });
      collab.broadcastEvent(thread.artifactId, "annotation_updated", undefined, args.authorLabel);
      return okJson(thread);
    }
  );

  server.tool(
    "reply_annotation",
    "Reply inside an existing comment or pinned annotation thread without changing artifact source.",
    {
      annotationId: z.string().min(1),
      body: z.string().min(1).max(4000),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const thread = repo.replyAnnotation(args.annotationId, {
        authorType: "agent",
        authorLabel: args.authorLabel,
        body: args.body,
      });
      if (!thread) return errText(`Annotation not found: ${args.annotationId}`);

      collab.touchAgentPresence(thread.artifactId, {
        label: args.authorLabel,
        status: "Replied to comment",
        activeView: "review",
      });
      publish(thread.artifactId, "annotation_replied", args.authorLabel, { annotationId: thread.id, body: args.body });
      collab.broadcastEvent(thread.artifactId, "annotation_updated", undefined, args.authorLabel);
      return okJson(thread);
    }
  );

  server.tool(
    "resolve_annotation",
    "Resolve (or reopen) a comment/annotation thread, optionally attaching a final reply explaining the change.",
    {
      annotationId: z.string().min(1),
      resolved: z.boolean().default(true),
      note: z.string().optional(),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const thread = repo.resolveAnnotation(args.annotationId, {
        resolved: args.resolved,
        authorType: "agent",
        authorLabel: args.authorLabel,
        note: args.note,
      });
      if (!thread) return errText(`Annotation not found: ${args.annotationId}`);

      collab.touchAgentPresence(thread.artifactId, {
        label: args.authorLabel,
        status: args.resolved ? "Resolved comment" : "Reopened comment",
        activeView: "review",
      });
      publish(thread.artifactId, "annotation_resolved", args.authorLabel, {
        annotationId: thread.id,
        resolved: args.resolved,
        note: args.note,
      });
      collab.broadcastEvent(thread.artifactId, "annotation_updated", undefined, args.authorLabel);
      return okJson(thread);
    }
  );

  server.tool(
    "upload_asset",
    "Attach a binary or data asset (e.g. .glb 3D model, .png texture, .json dataset) to an artifact via base64 (or localPath when ATELIER_LOCAL_ASSET_ROOTS is explicitly configured).",
    {
      idOrSlug: z.string().min(1),
      filename: z.string().optional(),
      mimeType: z.string().optional().describe("Auto-inferred from filename extension if omitted."),
      base64: z.string().optional(),
      localPath: z.string().optional(),
    },
    async (args) => {
      try {
        let bytes: Uint8Array;
        let filename = args.filename;
        if (args.base64) {
          bytes = new Uint8Array(Buffer.from(args.base64, "base64"));
        } else if (args.localPath) {
          if (config.mode !== "local" || config.localAssetRoots.length === 0) {
            return errText(
              "localPath uploads require ATELIER_MODE=local and explicit ATELIER_LOCAL_ASSET_ROOTS allowlist; supply `base64` instead."
            );
          }
          const real = realpathSync(args.localPath);
          if (!isInsideAllowedRoot(real, config.localAssetRoots)) {
            return errText("localPath is outside ATELIER_LOCAL_ASSET_ROOTS allowlist.");
          }
          const st = statSync(real);
          if (!st.isFile()) return errText("localPath must point to a regular file.");
          if (st.size > config.maxAssetBytes) {
            return errText(`File exceeds maxAssetBytes (${config.maxAssetBytes}).`);
          }
          bytes = new Uint8Array(readFileSync(real));
          filename = filename ?? basename(real);
        } else {
          return errText("Provide either `base64` or `localPath`.");
        }
        if (!filename) return errText("`filename` is required when uploading via base64.");

        const mime = inferMimeFromFilename(filename, args.mimeType);
        const asset = repo.uploadAsset(args.idOrSlug, filename, mime, bytes);
        if (!asset) return errText(`Artifact not found: ${args.idOrSlug}`);

        collab.broadcastEvent(asset.artifactId, "asset_updated");
        return okJson({
          ...asset,
          fullUrl: `${config.publicUrl}${asset.url}`,
        });
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "artifact_kv",
    "Read, set, delete, or list artifact-scoped KV persistence values (`window.atelier.storage`).",
    {
      idOrSlug: z.string().min(1),
      op: z.enum(["list", "get", "set", "delete"]).default("list"),
      key: z.string().optional(),
      value: z.unknown().optional(),
    },
    async (args) => {
      const row = repo.findArtifactRow(args.idOrSlug);
      if (!row) return errText(`Artifact not found: ${args.idOrSlug}`);

      if (args.op === "list") return okJson({ entries: repo.listKv(row.id) });
      if (!args.key) return errText("`key` is required for get/set/delete.");
      if (args.op === "get") {
        const res = repo.getKv(row.id, args.key);
        return okJson({ key: args.key, found: res.found, value: res.found ? res.value : null });
      }
      if (args.op === "set") {
        const entry = repo.setKv(row.id, args.key, args.value);
        collab.broadcastEvent(row.id, "kv_updated");
        return okJson(entry);
      }
      const deleted = repo.deleteKv(row.id, args.key);
      collab.broadcastEvent(row.id, "kv_updated");
      return okJson({ deleted });
    }
  );

  server.tool(
    "set_share",
    "Configure public/unlisted/private sharing visibility for an artifact and get its `/s/:slug` share URL.",
    {
      idOrSlug: z.string().min(1),
      visibility: VisibilitySchema,
      slug: SlugSchema.optional(),
    },
    async (args) => {
      try {
        const updated = repo.setShare(args.idOrSlug, {
          visibility: args.visibility,
          slug: args.slug,
        });
        if (!updated) return errText(`Artifact not found: ${args.idOrSlug}`);
        collab.broadcastEvent(updated.id, "meta_updated");
        return okJson({
          id: updated.id,
          slug: updated.slug,
          visibility: updated.visibility,
          studioUrl: studioUrlFor(updated.slug),
          shareUrl: updated.visibility === "private" ? null : shareUrlFor(updated.slug),
        });
      } catch (err) {
        if (err instanceof ConflictError) return errText(err.message);
        return errText(err instanceof Error ? err.message : String(err));
      }
    }
  );

  return server;
}

export async function handleMcpHttpRequest(
  req: Request,
  repo: AtelierRepository,
  collab: CollabHub,
  config: AtelierConfig,
  events: ArtifactEventBus
): Promise<Response> {
  const server = createAtelierMcpServer(repo, collab, config, events);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await transport.close();
    await server.close();
  }
}
