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
} from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import {
  ConflictError,
  PatchConflictError,
  inferMimeFromFilename,
  type AtelierRepository,
} from "../db/repository.js";
import type { CollabHub } from "../collab/rooms.js";

function okJson(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errText(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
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
  config: AtelierConfig
): McpServer {
  const server = new McpServer({
    name: "navuln-atelier",
    version: ATELIER_VERSION,
  });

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
      project: z.string().optional().describe("Optional T3 Code project name for grouping."),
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
        } else {
          collab.broadcastEvent(updated.id, "meta_updated", updated.latestVersion, args.authorLabel);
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
    "Read an artifact's metadata, latest (or specific version) file contents, revision history, and attached assets.",
    {
      idOrSlug: z.string().min(1),
      version: z.number().int().positive().optional(),
      authorLabel: z.string().default("T3 Agent"),
    },
    async (args) => {
      const artifact = repo.getArtifact(args.idOrSlug, args.version);
      if (!artifact) return errText(`Artifact not found: ${args.idOrSlug}`);

      const liveFiles = args.version === undefined ? collab.getLiveFiles(artifact.id) : null;
      collab.touchAgentPresence(artifact.id, {
        label: args.authorLabel,
        status: `Reading ${artifact.entryFile}`,
        activeFile: artifact.entryFile,
      });

      return okJson({
        ...artifact,
        files: liveFiles ?? artifact.files,
        studioUrl: studioUrlFor(artifact.slug),
        embedUrl: `${studioUrlFor(artifact.slug)}?embed=1`,
        shareUrl: artifact.visibility === "private" ? null : shareUrlFor(artifact.slug),
      });
    }
  );

  server.tool(
    "list_artifacts",
    "List artifacts in Navuln Atelier, optionally filtered by project, T3 Code threadId, artifact kind, or search query.",
    {
      project: z.string().optional(),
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
          studioUrl: studioUrlFor(a.slug),
          shareUrl: a.visibility === "private" ? null : shareUrlFor(a.slug),
        })),
      });
    }
  );

  server.tool(
    "delete_artifact",
    "Permanently delete an artifact and its revisions/comments.",
    { idOrSlug: z.string().min(1) },
    async (args) => {
      const deleted = repo.deleteArtifact(args.idOrSlug);
      if (!deleted) return errText(`Artifact not found: ${args.idOrSlug}`);
      collab.evictRoom(deleted.id);
      return okJson({ deleted: true, id: deleted.id });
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
  config: AtelierConfig
): Promise<Response> {
  const server = createAtelierMcpServer(repo, collab, config);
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
