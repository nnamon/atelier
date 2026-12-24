import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ATELIER_VERSION,
  ArtifactKindSchema,
  CreateAnnotationInputSchema,
  CreateArtifactInputSchema,
  CreateFeedbackDispatchInputSchema,
  PatchArtifactInputSchema,
  ReplyAnnotationInputSchema,
  ResolveAnnotationInputSchema,
  SetShareInputSchema,
  UpdateArtifactInputSchema,
  VisibilitySchema,
  formatFeedbackPrompt,
  normalizeFilePath,
  type ArtifactDetail,
  type AssetItem,
  type UpdateArtifactInput,
} from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import {
  checkLoginRateLimit,
  clearOwnerSession,
  isRequestAuthenticated,
  issueOwnerSession,
  requireOwnerAuth,
  resetLoginRateLimit,
  verifyOwnerSecret,
} from "../auth/auth.js";
import { readImageInfo } from "../db/image.js";
import {
  ConflictError,
  PatchConflictError,
  hasSameFiles,
  type AtelierRepository,
} from "../db/repository.js";
import type { CollabHub } from "../collab/rooms.js";
import {
  parseEventFilter,
  type ArtifactEventBus,
  type ArtifactEventRecord,
} from "../collab/events.js";
import { exportArtifactZip, renderSandboxHtml } from "../runtime/sandbox.js";
import { handleMcpHttpRequest } from "../mcp/server.js";
import { collectResources, rewriteMarkdownUrls } from "../runtime/resources.js";
import type { BackupScheduler } from "../backup/scheduler.js";
import { dispatchToT3Bridge } from "../t3/dispatch.js";
import { apiError, uploadBytes, uploadedFiles, zodError } from "./http.js";
import { artifactReceipt } from "../runtime/check.js";
import { decodeText, inferEntry, rawFileResponse } from "./uploads.js";
import { createProjectRouter } from "./projects.js";

function effectivePublicOrigin(req: Request, config: AtelierConfig): string {
  if (config.mode === "production") {
    return config.publicUrl;
  }
  try {
    return new URL(req.url).origin;
  } catch {
    return config.publicUrl;
  }
}

const SandboxPostSchema = z.object({
  version: z.number().int().positive().optional(),
  theme: z.enum(["light", "dark"]).default("light"),
  nonce: z.string().min(6).max(128).optional(),
  files: z.record(z.string(), z.string()).optional(),
});

const MAX_PREVIEW_BYTES = 1024 * 1024;
const MAX_PREVIEW_PX = 1600;
const PreviewQuerySchema = z.object({
  theme: z.enum(["light", "dark"]).default("light"),
  version: z.coerce.number().int().positive().optional(),
  /** Left out for a picture that was not taken in a browser window, which then counts as wide. */
  viewportWidth: z.coerce.number().int().positive().default(MAX_PREVIEW_PX),
  /** Set by a page that may still have been loading. */
  draft: z.literal("1").optional(),
});

export function createApiRouter(
  repo: AtelierRepository,
  collab: CollabHub,
  config: AtelierConfig,
  events: ArtifactEventBus,
  backups: BackupScheduler
): Hono {
  const api = new Hono();

  // -------------------- Reference for agents --------------------

  /** Served by the running server so an agent never works from an outdated copy. */
  const reference = (file: string) => (c: Context) => {
    const text = readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8");
    return c.body(text.replaceAll("http://127.0.0.1:4173", effectivePublicOrigin(c.req.raw, config)), 200, {
      "content-type": "text/markdown; charset=utf-8",
    });
  };
  api.get("/api/docs", reference("docs/api.md"));
  api.get("/api/skill", reference("skills/navuln-atelier/SKILL.md"));

  // -------------------- Health & Auth --------------------

  api.get("/api/health", (c) =>
    c.json({
      ok: true,
      name: "navuln-atelier",
      mode: config.mode,
      version: ATELIER_VERSION,
    })
  );

  api.get("/api/auth/session", (c) =>
    c.json({
      mode: config.mode,
      authenticated: isRequestAuthenticated(c, config),
      publicUrl: config.publicUrl,
      t3DispatchConfigured: Boolean(config.t3DispatchUrl),
      version: ATELIER_VERSION,
    })
  );

  api.post("/api/auth/login", async (c) => {
    const clientKey =
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      c.req.header("x-real-ip") ||
      "local";
    const rate = checkLoginRateLimit(clientKey);
    if (!rate.allowed) {
      return apiError(c, 429, "RATE_LIMITED", `Too many login attempts. Retry in ${rate.retryAfterSec}s.`);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = z.object({ secret: z.string().min(1) }).safeParse(body);
    if (!parsed.success) return zodError(c, parsed.error);
    if (!verifyOwnerSecret(parsed.data.secret, config)) {
      return apiError(c, 401, "UNAUTHORIZED", "Invalid credentials");
    }
    resetLoginRateLimit(clientKey);
    issueOwnerSession(c, config);
    return c.json({ ok: true, authenticated: true });
  });

  api.post("/api/auth/logout", (c) => {
    clearOwnerSession(c);
    return c.json({ ok: true });
  });

  // -------------------- Public Share Endpoints (Unauthenticated, Strict Scoping) --------------------

  api.get("/api/public/artifacts/:slug", (c) => {
    const slug = c.req.param("slug");
    const vParam = c.req.query("v");
    const version = vParam ? Number(vParam) : undefined;
    const artifact = repo.getPublicArtifact(slug, Number.isFinite(version) ? version : undefined);
    if (!artifact) {
      return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    }
    const used = repo.usedProjectPaths(artifact);
    return c.json({
      id: artifact.id,
      slug: artifact.slug,
      title: artifact.title,
      kind: artifact.kind,
      entryFile: artifact.entryFile,
      visibility: artifact.visibility,
      latestVersion: artifact.latestVersion,
      viewingVersion: artifact.viewingVersion,
      files: artifact.files,
      assets: artifact.assets,
      projectFiles: artifact.projectFiles.filter((f) => used.has(f.path)),
      updatedAt: artifact.updatedAt,
    });
  });

  api.get("/api/public/artifacts/:slug/sandbox", async (c) => {
    const slug = c.req.param("slug");
    const vParam = c.req.query("v");
    const version = vParam ? Number(vParam) : undefined;
    const theme = c.req.query("theme") === "dark" ? "dark" : "light";
    const nonce = c.req.query("nonce") || randomBytes(16).toString("hex");
    const artifact = repo.getPublicArtifact(slug, Number.isFinite(version) ? version : undefined);
    if (!artifact) {
      return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    }
    // Visitors cannot save anything, but the owner opening a share link can.
    const isOwnersLatest = artifact.viewingVersion === artifact.latestVersion && isRequestAuthenticated(c, config);
    const picture = isOwnersLatest ? repo.previewWanted(artifact, theme) : null;

    try {
      const rendered = await renderSandboxHtml({
        artifact,
        resources: collectResources(repo, artifact, {
          publicOrigin: effectivePublicOrigin(c.req.raw, config),
          onlyReferenced: true,
        }),
        config,
        nonce,
        theme,
        picture,
        studioMode: false,
        publicOrigin: effectivePublicOrigin(c.req.raw, config),
      });
      return c.json({
        nonce,
        html: rendered.html,
        compileMs: rendered.compileMs,
        cached: rendered.cached,
        pictureOf: picture && artifact.latestVersion,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to bundle artifact" },
        422
      );
    }
  });

  api.get("/api/public/artifacts/:slug/export/html", async (c) => {
    const slug = c.req.param("slug");
    const vParam = c.req.query("v");
    const version = vParam ? Number(vParam) : undefined;
    const artifact = repo.getPublicArtifact(slug, Number.isFinite(version) ? version : undefined);
    if (!artifact) {
      return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    }
    const theme = c.req.query("theme") === "dark" ? "dark" : "light";
    try {
      const rendered = await renderSandboxHtml({
        artifact,
        resources: collectResources(repo, artifact, {
          publicOrigin: effectivePublicOrigin(c.req.raw, config),
          onlyReferenced: true,
          inline: true,
        }),
        config,
        nonce: "export",
        theme,
        studioMode: false,
        standaloneExport: true,
        publicOrigin: effectivePublicOrigin(c.req.raw, config),
      });
      return new Response(rendered.html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-disposition": `attachment; filename="${artifact.slug}.html"`,
        },
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Export failed" },
        422
      );
    }
  });

  // Sandboxed, CORS-safe binary asset route (`/blob/:token/:filename` so Vite `/assets/*` never collides)
  api.get("/blob/:token/:filename", (c) => {
    const token = c.req.param("token");
    const filename = c.req.param("filename");
    const payload = repo.getAssetPayloadByToken(token, filename);
    if (!payload) {
      const shared = repo.projects.getFileByToken(token);
      if (!shared || shared.filename !== filename) return apiError(c, 404, "NOT_FOUND", "Asset not found");
      const inline = /^(image\/(?!svg)|audio\/|video\/|font\/|model\/)/.test(shared.mimeType);
      return new Response(new Blob([shared.bytes as BlobPart]), {
        headers: {
          "content-type": shared.mimeType,
          "content-length": String(shared.bytes.byteLength),
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "cache-control": "private, no-store",
          ...(inline
            ? {}
            : { "content-disposition": `attachment; filename="${shared.filename.replace(/[^\w. -]/g, "_")}"` }),
        },
      });
    }

    const isPrivate = payload.visibility === "private";
    const forceDownload =
      payload.asset.mime_type === "image/svg+xml" ||
      payload.asset.mime_type === "text/html" ||
      payload.asset.mime_type === "application/pdf";

    const headers: Record<string, string> = {
      "content-type": payload.asset.mime_type,
      "content-length": String(payload.bytes.byteLength),
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": isPrivate
        ? "private, no-store"
        : "public, max-age=31536000, immutable",
    };
    if (forceDownload) {
      headers["content-disposition"] = `attachment; filename="${payload.asset.filename}"`;
    }

    return new Response(new Blob([payload.bytes as BlobPart]), { headers });
  });

  // -------------------- Authenticated MCP Endpoint --------------------

  api.all("/mcp", requireOwnerAuth(config), async (c) => {
    return handleMcpHttpRequest(c.req.raw, repo, collab, config, events);
  });

  // -------------------- Authenticated Studio API --------------------

  const authed = new Hono();
  authed.use("*", requireOwnerAuth(config));

  authed.get("/backups", (c) => c.json(backups.status()));

  authed.post("/backups", async (c) => {
    if (!config.backupDir) return apiError(c, 400, "BACKUPS_OFF", "Backups are not turned on");
    await backups.run("manual");
    return c.json(backups.status());
  });

  authed.get("/artifacts", (c) => {
    const kindRaw = c.req.query("kind");
    const visRaw = c.req.query("visibility");
    const parsed = z
      .object({
        kind: ArtifactKindSchema.optional(),
        visibility: VisibilitySchema.optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
      })
      .safeParse({ kind: kindRaw || undefined, visibility: visRaw || undefined, limit: c.req.query("limit") || undefined });
    if (!parsed.success) return zodError(c, parsed.error);
    const { kind, visibility, limit } = parsed.data;
    const items = repo.listArtifacts({
      project: c.req.query("project") || undefined,
      threadId: c.req.query("threadId") || undefined,
      kind,
      visibility,
      query: c.req.query("q") || undefined,
      starred: c.req.query("starred") === "1",
      trashed: c.req.query("trashed") === "1",
      limit,
    });
    return c.json({ artifacts: items, active: collab.getActiveArtifacts() });
  });

  authed.route("/projects", createProjectRouter(repo, collab, events, config));

  authed.get("/inbox", (c) => c.json({ threads: repo.listInbox() }));

  authed.get("/activity", (c) =>
    c.json({
      items: repo.listActivity({
        project: c.req.query("project") || undefined,
        limit: Number(c.req.query("limit")) || undefined,
      }),
    })
  );

  /** Pings (no data) whenever anything in the workspace changes, so open libraries refetch. */
  authed.get("/stream", (c) => {
    const encoder = new TextEncoder();
    let stop = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const push = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            stop();
          }
        };
        const unsubscribe = events.onWorkspaceChange(() => push("data: change\n\n"));
        const keepalive = setInterval(() => push(": keepalive\n\n"), 20_000);
        stop = () => {
          clearInterval(keepalive);
          unsubscribe();
        };
        c.req.raw.signal.addEventListener("abort", stop, { once: true });
        push(": connected\n\n");
      },
      cancel: () => stop(),
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" },
    });
  });

  /** Text parts become source files and binary parts become assets, so a page and its images go up together. */
  const createFromDisk = async (c: Context) => {
    const form = await c.req.formData();
    const uploads = uploadedFiles(form);
    if (uploads.length === 0) return apiError(c, 400, "BAD_REQUEST", "Expected multipart field `file`");
    const files: Record<string, string> = {};
    const binaries: Array<{ name: string; mimeType?: string; bytes: Uint8Array }> = [];
    for (const upload of uploads) {
      const bytes = await uploadBytes(upload);
      const text = decodeText(bytes);
      if (text === null) binaries.push({ name: upload.name, mimeType: upload.type || undefined, bytes });
      else files[normalizeFilePath(upload.name)] = text;
    }
    const fields: Record<string, unknown> = {};
    form.forEach((value, key) => {
      if (typeof value === "string" && key !== "file") {
        fields[key] = key === "tags" ? value.split(",").map((t) => t.trim()).filter(Boolean) : value;
      }
    });
    const kind = fields.kind === undefined ? undefined : ArtifactKindSchema.safeParse(fields.kind).data;
    const entry = inferEntry(Object.keys(files), kind);
    const parsed = CreateArtifactInputSchema.safeParse({
      ...(entry ?? {}),
      title: uploads[0]!.name,
      ...fields,
      files,
    });
    if (!parsed.success) return zodError(c, parsed.error);
    const created = repo.createArtifact(parsed.data);
    const failed: Array<{ path: string; error: string }> = [];
    for (const binary of binaries) {
      try {
        repo.uploadAsset(created.id, binary.name, binary.mimeType, binary.bytes);
      } catch (err) {
        failed.push({ path: binary.name, error: err instanceof Error ? err.message : String(err) });
      }
    }
    events.publish(created.id, {
      type: "artifact_created",
      authorType: parsed.data.authorType,
      authorLabel: parsed.data.authorLabel,
    });
    const receipt = await artifactReceipt(repo, config, repo.getArtifact(created.id)!);
    return c.json({ ...receipt, ...(failed.length > 0 ? { failed } : {}) }, 201);
  };

  authed.post("/artifacts", async (c) => {
    if ((c.req.header("content-type") ?? "").includes("multipart/form-data")) {
      try {
        return await createFromDisk(c);
      } catch (err) {
        if (err instanceof ConflictError) return apiError(c, 409, "CONFLICT", err.message);
        return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
      }
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = CreateArtifactInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);
    try {
      const created = repo.createArtifact(parsed.data);
      events.publish(created.id, {
        type: "artifact_created",
        authorType: parsed.data.authorType,
        authorLabel: parsed.data.authorLabel,
      });
      return c.json({ artifact: created }, 201);
    } catch (err) {
      if (err instanceof ConflictError) return apiError(c, 409, "CONFLICT", err.message);
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  authed.get("/artifacts/:id", (c) => {
    const vParam = c.req.query("v");
    const version = vParam ? Number(vParam) : undefined;
    const artifact = repo.getArtifact(
      c.req.param("id"),
      Number.isFinite(version) ? version : undefined
    );
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    const liveFiles = version === undefined ? collab.getLiveFiles(artifact.id) : null;
    const annotations = repo.listAnnotations(artifact.id);
    const diff = repo.getDiff(artifact.id, undefined, undefined, liveFiles ?? undefined);
    const kv = repo.listKv(artifact.id);
    const presence = collab.getPresence(artifact.id);

    return c.json({
      artifact: {
        ...artifact,
        files: liveFiles ?? artifact.files,
      },
      annotations,
      diff,
      kv,
      presence,
      watchers: events.getWatchers(artifact.id),
    });
  });

  /** Saves an update over any live human edits and tells open editors, watchers and the library. */
  const applyUpdate = (id: string, input: UpdateArtifactInput): ArtifactDetail | null => {
    collab.flushHumanCheckpoint(id, "Human edit before update");
    const result = repo.updateArtifact(id, input);
    if (!result) return null;
    const { artifact: updated, createdRevision } = result;
    if (createdRevision) {
      collab.syncExternalFilesToRoom(updated.id, updated.files, `rest:${input.authorLabel}`);
      collab.broadcastEvent(updated.id, "revision_created", updated.latestVersion, input.authorLabel);
      events.publish(updated.id, {
        type: "revision_created",
        authorType: input.authorType,
        authorLabel: input.authorLabel,
        payload: { version: updated.latestVersion, message: input.message },
      });
    } else {
      collab.broadcastEvent(updated.id, "meta_updated", updated.latestVersion, input.authorLabel);
      events.pingWorkspace();
    }
    return updated;
  };

  authed.get("/artifacts/:id/files/:path{.+}", (c) => {
    const version = z.coerce.number().int().positive().optional().safeParse(c.req.query("v") || undefined);
    if (!version.success) return apiError(c, 400, "BAD_REQUEST", "Invalid version");
    const artifact = repo.getArtifact(c.req.param("id"), version.data);
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact or version not found");
    const files = (version.data === undefined && collab.getLiveFiles(artifact.id)) || artifact.files;
    const path = c.req.param("path");
    if (!Object.hasOwn(files, path)) {
      return apiError(c, 404, "NOT_FOUND", `No file "${path}". Files: ${Object.keys(files).join(", ")}`);
    }
    return rawFileResponse(path, "text/plain", files[path]!);
  });

  /** `curl -T page.html …/files/`: replaces or adds one source file from the raw request body. */
  authed.put("/artifacts/:id/files/:path{.+}", async (c) => {
    const row = repo.findArtifactRow(c.req.param("id"));
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    if (Number(c.req.header("content-length") ?? 0) > config.maxAssetBytes) {
      return apiError(c, 413, "TOO_LARGE", "File is too large");
    }
    const text = decodeText(new Uint8Array(await c.req.arrayBuffer()));
    if (text === null) {
      return apiError(c, 400, "BINARY_FILE", "Source files are UTF-8 text. Send binary files to /assets or /api/projects/<project>/files.");
    }
    try {
      const parsed = UpdateArtifactInputSchema.safeParse({
        files: { [normalizeFilePath(c.req.param("path"))]: text },
        message: c.req.query("message"),
        authorLabel: c.req.query("authorLabel"),
        ifVersion: c.req.query("ifVersion") ? Number(c.req.query("ifVersion")) : undefined,
      });
      if (!parsed.success) return zodError(c, parsed.error);
      return c.json(await artifactReceipt(repo, config, applyUpdate(row.id, parsed.data)!));
    } catch (err) {
      if (err instanceof ConflictError) return apiError(c, 409, "CONFLICT", err.message);
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  const handleArtifactUpdate = async (c: Context) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = UpdateArtifactInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    try {
      const updated = applyUpdate(row.id, parsed.data);
      if (!updated) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
      return c.json({ artifact: updated });
    } catch (err) {
      if (err instanceof ConflictError) return apiError(c, 409, "CONFLICT", err.message);
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  };
  authed.put("/artifacts/:id", handleArtifactUpdate);
  authed.patch("/artifacts/:id", handleArtifactUpdate);

  authed.post("/artifacts/:id/patch", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = PatchArtifactInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    try {
      collab.flushHumanCheckpoint(row.id);
      const liveFiles = collab.getLiveFiles(row.id);
      const targetPath = parsed.data.filePath
        ? normalizeFilePath(parsed.data.filePath)
        : row.entry_file;
      const res = repo.patchArtifact(
        row.id,
        { ...parsed.data, filePath: targetPath },
        liveFiles?.[targetPath]
      );
      if (!res) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

      collab.syncExternalFilesToRoom(res.artifact.id, res.artifact.files, `rest:${parsed.data.authorLabel}`);
      collab.broadcastEvent(
        res.artifact.id,
        "revision_created",
        res.artifact.latestVersion,
        parsed.data.authorLabel
      );
      events.publish(res.artifact.id, {
        type: "revision_created",
        authorType: parsed.data.authorType,
        authorLabel: parsed.data.authorLabel,
        payload: { version: res.artifact.latestVersion, message: parsed.data.message },
      });
      return c.json({ artifact: res.artifact, filePath: res.filePath });
    } catch (err) {
      if (err instanceof PatchConflictError) {
        return c.json(
          { error: err.message, code: "CONFLICT", filePath: err.filePath, currentContent: err.currentContent },
          409
        );
      }
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  /** Moves to Trash. `?permanent=1` purges an artifact that is already there. */
  authed.delete("/artifacts/:id", (c) => {
    const id = c.req.param("id");
    if (c.req.query("permanent") === "1") {
      if (!repo.purgeArtifact(id)) {
        return apiError(c, 404, "NOT_FOUND", "Only artifacts already in Trash can be deleted permanently");
      }
      events.pingWorkspace();
      return c.json({ ok: true });
    }
    const row = repo.findArtifactRow(id);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    // Unsaved live edits must survive a trip through Trash.
    collab.flushHumanCheckpoint(row.id, "Human edit before moving to Trash");
    repo.trashArtifact(row.id);
    collab.broadcastEvent(row.id, "trashed");
    collab.evictRoom(row.id);
    events.clearArtifact(row.id);
    events.pingWorkspace();
    return c.json({ ok: true, id: row.id });
  });

  authed.post("/artifacts/:id/untrash", (c) => {
    const artifact = repo.untrashArtifact(c.req.param("id"));
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact is not in Trash");
    events.pingWorkspace();
    return c.json({ artifact });
  });

  authed.post("/artifacts/:id/duplicate", async (c) => {
    const parsed = z
      .object({ title: z.string().trim().min(1).max(200).optional(), authorLabel: z.string().max(80).default("You") })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return zodError(c, parsed.error);
    const row = repo.findArtifactRow(c.req.param("id"));
    const artifact =
      row &&
      repo.duplicateArtifact(row.id, {
        ...parsed.data,
        authorType: "human",
        files: collab.getLiveFiles(row.id) ?? undefined,
      });
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    events.publish(artifact.id, {
      type: "artifact_created",
      authorType: "human",
      authorLabel: parsed.data.authorLabel,
    });
    return c.json({ artifact }, 201);
  });

  /** The picture on a library card. `v` names its contents, so a browser can keep that one forever. */
  authed.get("/artifacts/:id/preview", (c) => {
    const row = repo.findArtifactRow(c.req.param("id"));
    const picture = row && repo.previews.read(row.id, c.req.query("theme") === "dark" ? "dark" : "light");
    if (!picture) return apiError(c, 404, "NOT_FOUND", "No preview yet. Open the artifact in a browser, or PUT an image here.");
    const wanted = c.req.query("v");
    return new Response(new Blob([picture.bytes as BlobPart]), {
      headers: {
        "content-type": picture.mimeType,
        "x-content-type-options": "nosniff",
        "cache-control": wanted && picture.sha256.startsWith(wanted) ? "private, max-age=31536000, immutable" : "no-cache",
      },
    });
  });

  authed.put("/artifacts/:id/preview", async (c) => {
    const row = repo.findArtifactRow(c.req.param("id"));
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const isTooLarge = Number(c.req.header("content-length") ?? 0) > MAX_PREVIEW_BYTES;
    const bytes = isTooLarge ? new Uint8Array() : new Uint8Array(await c.req.arrayBuffer());
    const image = bytes.byteLength <= MAX_PREVIEW_BYTES ? readImageInfo(bytes) : null;
    if (!image || image.width > MAX_PREVIEW_PX || image.height > MAX_PREVIEW_PX) {
      return apiError(c, 400, "BAD_IMAGE", "Send a PNG, JPEG or WebP of at most 1 MB and 1600 x 1600 pixels as the request body");
    }
    const query = PreviewQuerySchema.safeParse(c.req.query());
    if (!query.success) return zodError(c, query.error);
    const { theme, version = row.latest_version, viewportWidth, draft } = query.data;
    if (version > row.latest_version) return apiError(c, 400, "BAD_REQUEST", `There is no version ${version}`);
    const isDraft = draft === "1";
    const saved = repo.previews.save(row.id, { theme, version, viewportWidth, isDraft, mimeType: image.mimeType, bytes });
    if (saved) events.pingWorkspace();
    return c.json({ saved });
  });

  authed.delete("/artifacts/:id/preview", (c) => {
    const row = repo.findArtifactRow(c.req.param("id"));
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    repo.previews.remove(row.id);
    events.pingWorkspace();
    return c.json({ ok: true });
  });

  /** The opening of a text artifact, for its library card. */
  authed.get("/artifacts/:id/excerpt", (c) => {
    const artifact = repo.getArtifact(c.req.param("id"));
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const resources = collectResources(repo, artifact, { publicOrigin: "", onlyReferenced: false });
    return c.json({ content: rewriteMarkdownUrls((artifact.files[artifact.entryFile] ?? "").slice(0, 5000), resources) });
  });

  authed.post("/artifacts/:id/revisions/:version/restore", async (c) => {
    const version = Number(c.req.param("version"));
    if (!Number.isFinite(version)) return apiError(c, 400, "BAD_REQUEST", "Invalid version");
    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    collab.flushHumanCheckpoint(row.id, "Human edit before restore");
    const body = await c.req.json().catch(() => ({}));
    const authorLabel = typeof body?.authorLabel === "string" ? body.authorLabel.slice(0, 80) : "Human";
    const restored = repo.restoreRevision(row.id, version, "human", authorLabel);
    if (!restored) return apiError(c, 404, "NOT_FOUND", "Revision not found");
    collab.syncExternalFilesToRoom(restored.id, restored.files, "restore");
    collab.broadcastEvent(restored.id, "revision_created", restored.latestVersion, authorLabel);
    events.publish(restored.id, {
      type: "revision_created",
      authorType: "human",
      authorLabel,
      payload: { version: restored.latestVersion, message: `Restored v${version}` },
    });
    return c.json({ artifact: restored });
  });

  authed.post("/artifacts/:id/checkpoint", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const message = typeof body?.message === "string" ? body.message : "Manual save";
    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const saved = collab.flushHumanCheckpoint(row.id, message);
    const artifact = repo.getArtifact(row.id);
    return c.json({ saved, artifact });
  });

  authed.get("/artifacts/:id/diff", (c) => {
    const fromParam = c.req.query("from");
    const toParam = c.req.query("to");
    const fromVersion =
      fromParam !== undefined && fromParam !== "" && Number.isFinite(Number(fromParam))
        ? Number(fromParam)
        : undefined;
    const toVersion =
      toParam !== undefined && toParam !== "" && Number.isFinite(Number(toParam))
        ? Number(toParam)
        : undefined;
    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const liveFiles = toVersion === undefined ? collab.getLiveFiles(row.id) ?? undefined : undefined;
    const diff = repo.getDiff(row.id, fromVersion, toVersion, liveFiles);
    if (!diff) return apiError(c, 404, "NOT_FOUND", "Diff unavailable");
    return c.json(diff);
  });

  const handleShareUpdate = async (c: Context) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = SetShareInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);
    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    try {
      const updated = repo.setShare(idParam, parsed.data);
      if (!updated) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
      collab.broadcastEvent(updated.id, "meta_updated");
      events.pingWorkspace();
      return c.json({
        artifact: updated,
        shareUrl: updated.visibility === "private" ? null : `/s/${updated.slug}`,
      });
    } catch (err) {
      if (err instanceof ConflictError) return apiError(c, 409, "CONFLICT", err.message);
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  };
  authed.post("/artifacts/:id/share", handleShareUpdate);
  authed.put("/artifacts/:id/share", handleShareUpdate);

  authed.post("/artifacts/:id/sandbox", async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const parsed = SandboxPostSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const { version: vParam, theme, files } = parsed.data;
    const nonce = parsed.data.nonce ?? randomBytes(16).toString("hex");
    const artifact = repo.getArtifact(c.req.param("id"), vParam);
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    const filesOverride =
      files ?? (vParam === undefined ? collab.getLiveFiles(artifact.id) ?? artifact.files : artifact.files);
    // The library shows the latest saved version, never an older one or an edit in progress.
    const isLatest = artifact.viewingVersion === artifact.latestVersion && hasSameFiles(filesOverride, artifact.files);
    const picture = isLatest ? repo.previewWanted(artifact, theme) : null;

    try {
      const rendered = await renderSandboxHtml({
        artifact: { ...artifact, files: filesOverride },
        resources: collectResources(repo, { ...artifact, files: filesOverride }, {
          publicOrigin: effectivePublicOrigin(c.req.raw, config),
          onlyReferenced: false,
        }),
        config,
        nonce,
        theme,
        picture,
        studioMode: true,
        publicOrigin: effectivePublicOrigin(c.req.raw, config),
      });
      return c.json({
        nonce,
        html: rendered.html,
        compileMs: rendered.compileMs,
        cached: rendered.cached,
        pictureOf: picture && artifact.latestVersion,
      });
    } catch (err) {
      return apiError(c, 422, "BUILD_FAILED", err instanceof Error ? err.message : "Bundle failed");
    }
  });

  // Exports
  authed.get("/artifacts/:id/export/html", async (c) => {
    const artifact = repo.getArtifact(c.req.param("id"));
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const theme = c.req.query("theme") === "dark" ? "dark" : "light";
    const liveFiles = collab.getLiveFiles(artifact.id) ?? artifact.files;
    try {
      const rendered = await renderSandboxHtml({
        artifact: { ...artifact, files: liveFiles },
        resources: collectResources(repo, { ...artifact, files: liveFiles }, {
          publicOrigin: effectivePublicOrigin(c.req.raw, config),
          onlyReferenced: true,
          inline: true,
        }),
        config,
        nonce: "export",
        theme,
        studioMode: false,
        standaloneExport: true,
        publicOrigin: effectivePublicOrigin(c.req.raw, config),
      });
      return new Response(rendered.html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-disposition": `attachment; filename="${artifact.slug}.html"`,
        },
      });
    } catch (err) {
      return apiError(c, 422, "BUILD_FAILED", err instanceof Error ? err.message : "Export failed");
    }
  });

  authed.get("/artifacts/:id/export/zip", (c) => {
    const artifact = repo.getArtifact(c.req.param("id"));
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const liveFiles = collab.getLiveFiles(artifact.id) ?? artifact.files;
    const assets = repo.getAssetBytesList(artifact.id);
    const zipBytes = exportArtifactZip(
      { ...artifact, files: liveFiles },
      assets,
      [...repo.usedProjectPaths({ ...artifact, files: liveFiles })].flatMap((path) => {
        const payload = repo.projects.readFile(artifact.project!, path);
        return payload ? [{ path, bytes: payload.bytes }] : [];
      })
    );
    return new Response(new Blob([zipBytes as BlobPart]), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${artifact.slug}-v${artifact.latestVersion}.zip"`,
      },
    });
  });

  // -------------------- Threaded Annotations & Comments --------------------

  authed.get("/artifacts/:id/annotations", (c) => {
    if (!repo.findArtifactRow(c.req.param("id"))) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const status = c.req.query("status");
    const validStatus = status === "open" || status === "resolved" ? status : undefined;
    return c.json({ annotations: repo.listAnnotations(c.req.param("id"), validStatus) });
  });

  authed.post("/artifacts/:id/annotations", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = CreateAnnotationInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const thread = repo.createAnnotation(c.req.param("id"), parsed.data);
    if (!thread) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    collab.broadcastEvent(thread.artifactId, "annotation_updated", undefined, parsed.data.authorLabel);
    const { notifiedWatchers } = events.publish(thread.artifactId, {
      type: "annotation_created",
      authorType: parsed.data.authorType,
      authorLabel: parsed.data.authorLabel,
      payload: {
        annotationId: thread.id,
        body: thread.body,
        anchor: thread.anchor,
      },
    });
    return c.json({ annotation: thread, notifiedWatchers }, 201);
  });

  authed.post("/annotations/:annotationId/replies", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = ReplyAnnotationInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const thread = repo.replyAnnotation(c.req.param("annotationId"), parsed.data);
    if (!thread) return apiError(c, 404, "NOT_FOUND", "Annotation not found");
    collab.broadcastEvent(thread.artifactId, "annotation_updated", undefined, parsed.data.authorLabel);
    const { notifiedWatchers } = events.publish(thread.artifactId, {
      type: "annotation_replied",
      authorType: parsed.data.authorType,
      authorLabel: parsed.data.authorLabel,
      payload: {
        annotationId: thread.id,
        body: parsed.data.body,
      },
    });
    return c.json({ annotation: thread, notifiedWatchers });
  });

  authed.post("/annotations/:annotationId/resolve", async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const parsed = ResolveAnnotationInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const thread = repo.resolveAnnotation(c.req.param("annotationId"), parsed.data);
    if (!thread) return apiError(c, 404, "NOT_FOUND", "Annotation not found");
    collab.broadcastEvent(thread.artifactId, "annotation_updated", undefined, parsed.data.authorLabel);
    events.publish(thread.artifactId, {
      type: "annotation_resolved",
      authorType: parsed.data.authorType,
      authorLabel: parsed.data.authorLabel,
      payload: {
        annotationId: thread.id,
        resolved: parsed.data.resolved,
        note: parsed.data.note,
      },
    });
    return c.json({ annotation: thread });
  });

  authed.delete("/annotations/:annotationId", (c) => {
    const removed = repo.deleteAnnotation(c.req.param("annotationId"));
    if (!removed) return apiError(c, 404, "NOT_FOUND", "Annotation not found");
    collab.broadcastEvent(removed.artifactId, "annotation_updated");
    events.pingWorkspace();
    return c.json({ ok: true });
  });

  // -------------------- Feedback Queue & Prompt Formatter --------------------

  authed.get("/artifacts/:id/feedback/prompt", (c) => {
    const artifact = repo.getArtifact(c.req.param("id"));
    if (!artifact) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const liveFiles = collab.getLiveFiles(artifact.id) ?? undefined;
    const annotations = repo.listAnnotations(artifact.id, "open");
    const diff = repo.getDiff(artifact.id, undefined, undefined, liveFiles);
    const summary = c.req.query("summary") || undefined;
    const prompt = formatFeedbackPrompt({
      artifactId: artifact.id,
      slug: artifact.slug,
      title: artifact.title,
      version: artifact.latestVersion,
      studioUrl: `${effectivePublicOrigin(c.req.raw, config)}/a/${artifact.slug}`,
      summary,
      annotations,
      diff: diff?.diff ?? null,
    });
    return c.json({ prompt });
  });

  authed.post("/artifacts/:id/feedback", async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const parsed = CreateFeedbackDispatchInputSchema.safeParse(raw);
    if (!parsed.success) return zodError(c, parsed.error);

    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    collab.flushHumanCheckpoint(row.id, "Human edits included in feedback");
    const liveFiles = collab.getLiveFiles(row.id) ?? undefined;

    const dispatch = repo.createFeedbackDispatch(
      row.id,
      parsed.data,
      `${effectivePublicOrigin(c.req.raw, config)}/a/${row.slug}`,
      liveFiles
    );
    if (!dispatch) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    const bridge = await dispatchToT3Bridge(dispatch, config);
    const { notifiedWatchers } = events.publish(row.id, {
      type: "feedback_dispatched",
      authorType: "human",
      authorLabel: "Human",
      payload: {
        dispatchId: dispatch.id,
        summary: dispatch.summary,
        annotationCount: dispatch.annotationIds.length,
      },
    });
    if (bridge.delivered || notifiedWatchers > 0) {
      repo.markDispatchStatus(dispatch.id, "delivered");
      dispatch.status = "delivered";
    }
    collab.broadcastEvent(row.id, "feedback_dispatched");
    return c.json({ dispatch, bridge, notifiedWatchers }, 201);
  });

  authed.get("/artifacts/:id/feedback", (c) => {
    if (!repo.findArtifactRow(c.req.param("id"))) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    return c.json({ dispatches: repo.listFeedbackDispatches(c.req.param("id")) });
  });

  // -------------------- Agent Event Subscriptions (SSE + Blocking /wait) --------------------

  const buildWatchSnapshot = (
    artifactId: string,
    slug: string,
    title: string,
    req: Request,
    matchedEvents: ArtifactEventRecord[],
    timedOut: boolean
  ) => {
    const liveFiles = collab.getLiveFiles(artifactId) ?? undefined;
    const openAnnotations = repo.listAnnotations(artifactId, "open");
    const diff = repo.getDiff(artifactId, undefined, undefined, liveFiles);
    const artifact = repo.getArtifact(artifactId);
    const prompt = formatFeedbackPrompt({
      artifactId,
      slug,
      title,
      version: artifact?.latestVersion ?? 1,
      studioUrl: `${effectivePublicOrigin(req, config)}/a/${slug}`,
      summary:
        matchedEvents.find((e) => e.type === "feedback_dispatched")?.payload?.summary as
          | string
          | undefined,
      annotations: openAnnotations,
      diff: diff?.diff ?? null,
    });
    return {
      timedOut,
      artifactId,
      slug,
      cursor: events.getCursor(artifactId),
      events: matchedEvents,
      openAnnotations,
      diff: diff
        ? {
            fromVersion: diff.fromVersion,
            toVersion: diff.toVersion,
            additions: diff.diff.additions,
            deletions: diff.diff.deletions,
            unified: diff.diff.unified,
          }
        : null,
      prompt,
    };
  };

  /**
   * One-shot blocking watch endpoint for coding agents (zero polling, zero idle tokens).
   * Wakes immediately on human comments, replies, or "Send to agent" dispatches.
   */
  authed.get("/artifacts/:id/wait", async (c) => {
    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    const types = parseEventFilter(c.req.query("events"));
    const includeAgent = c.req.query("includeAgent") === "1" || c.req.query("includeAgent") === "true";
    const afterParam = c.req.query("after") ?? c.req.header("last-event-id");
    const afterSeq =
      afterParam !== undefined && /^\d+$/.test(afterParam)
        ? Number(afterParam)
        : events.getCursor(row.id);
    const timeoutSec = Math.min(
      600,
      Math.max(1, Number(c.req.query("timeout") ?? 300) || 300)
    );
    const agentLabel = (c.req.query("agent") ?? "Agent").trim().slice(0, 60) || "Agent";

    // Immediate catch-up if matching events occurred since `after`
    const missed = events.getSince(row.id, afterSeq, types, includeAgent);
    if (missed.length > 0) {
      return c.json(buildWatchSnapshot(row.id, row.slug, row.title, c.req.raw, missed, false));
    }

    const result = await new Promise<{ events: ArtifactEventRecord[]; timedOut: boolean }>(
      (resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let heartbeat: ReturnType<typeof setInterval> | null = null;

        const { watcherId, unsubscribe } = events.subscribe(row.id, {
          agentLabel,
          types,
          includeAgent,
          onEvent: (ev) => {
            finish([ev], false);
          },
        });
        const actorId = `watcher:${watcherId}`;

        const touchPresence = () =>
          collab.touchAgentPresence(row.id, {
            actorId,
            label: agentLabel,
            status: "Listening for feedback",
            activeView: "review",
          });
        touchPresence();
        heartbeat = setInterval(touchPresence, 20_000);
        if (typeof heartbeat.unref === "function") heartbeat.unref();

        const cleanup = () => {
          if (timer) clearTimeout(timer);
          if (heartbeat) clearInterval(heartbeat);
          unsubscribe();
          collab.removeAgentPresence(row.id, actorId);
          c.req.raw.signal.removeEventListener("abort", onAbort);
        };

        const finish = (matched: ArtifactEventRecord[], timedOut: boolean) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ events: matched, timedOut });
        };

        const onAbort = () => finish([], true);
        c.req.raw.signal.addEventListener("abort", onAbort, { once: true });
        if (c.req.raw.signal.aborted) {
          finish([], true);
          return;
        }

        timer = setTimeout(() => finish([], true), timeoutSec * 1000);
        if (typeof timer.unref === "function") timer.unref();
      }
    );

    return c.json(
      buildWatchSnapshot(row.id, row.slug, row.title, c.req.raw, result.events, result.timedOut)
    );
  });

  /**
   * Standard Server-Sent Events (SSE) subscription stream for continuous watchers.
   */
  authed.get("/artifacts/:id/events", (c) => {
    const idParam = c.req.param("id");
    if (!idParam) return apiError(c, 400, "BAD_REQUEST", "Missing artifact id");
    const row = repo.findArtifactRow(idParam);
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");

    const types = parseEventFilter(c.req.query("events"));
    const includeAgent = c.req.query("includeAgent") === "1" || c.req.query("includeAgent") === "true";
    const afterParam = c.req.query("after") ?? c.req.header("last-event-id");
    const afterSeq =
      afterParam !== undefined && /^\d+$/.test(afterParam)
        ? Number(afterParam)
        : events.getCursor(row.id);
    const agentLabel = (c.req.query("agent") ?? "Agent").trim().slice(0, 60) || "Agent";

    const encoder = new TextEncoder();
    let cleanupFn: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const push = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            close();
          }
        };

        const { watcherId, unsubscribe } = events.subscribe(row.id, {
          agentLabel,
          types,
          includeAgent,
          onEvent: (ev) => {
            push(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          },
        });
        const actorId = `watcher:${watcherId}`;

        const touchPresence = () =>
          collab.touchAgentPresence(row.id, {
            actorId,
            label: agentLabel,
            status: "Subscribed to events",
            activeView: "review",
          });
        touchPresence();

        const keepalive = setInterval(() => {
          touchPresence();
          push(`: keepalive ${Date.now()}\n\n`);
        }, 20_000);
        if (typeof keepalive.unref === "function") keepalive.unref();

        const close = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepalive);
          unsubscribe();
          collab.removeAgentPresence(row.id, actorId);
          c.req.raw.signal.removeEventListener("abort", close);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        cleanupFn = close;

        c.req.raw.signal.addEventListener("abort", close, { once: true });

        push(
          `event: connected\ndata: ${JSON.stringify({
            artifactId: row.id,
            slug: row.slug,
            cursor: events.getCursor(row.id),
            watchers: events.getWatchers(row.id),
          })}\n\n`
        );

        const missed = events.getSince(row.id, afterSeq, types, includeAgent);
        for (const ev of missed) {
          push(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
      },
      cancel() {
        cleanupFn?.();
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  });

  // -------------------- Assets --------------------

  authed.post("/artifacts/:id/assets", async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    const contentLength = Number(c.req.header("content-length") ?? 0);
    if (contentLength > config.maxAssetBytes * 1.4) {
      return apiError(c, 413, "TOO_LARGE", "Upload is too large; send fewer files at once");
    }

    try {
      if (contentType.includes("multipart/form-data")) {
        const form = await c.req.formData();
        const uploads = uploadedFiles(form);
        if (uploads.length === 0) return apiError(c, 400, "BAD_REQUEST", "Expected multipart field `file`");
        const assets: AssetItem[] = [];
        for (const file of uploads) {
          const bytes = await uploadBytes(file);
          const asset = repo.uploadAsset(c.req.param("id"), file.name || "asset.bin", file.type || undefined, bytes);
          if (!asset) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
          collab.broadcastEvent(asset.artifactId, "asset_updated");
          assets.push(asset);
        }
        return c.json({ asset: assets[0], assets }, 201);
      }

      const body = await c.req.json().catch(() => null);
      const parsed = z
        .object({
          filename: z.string().min(1),
          mimeType: z.string().optional(),
          base64: z.string().min(1),
        })
        .safeParse(body);
      if (!parsed.success) return zodError(c, parsed.error);
      const bytes = new Uint8Array(Buffer.from(parsed.data.base64, "base64"));
      const asset = repo.uploadAsset(
        c.req.param("id"),
        parsed.data.filename,
        parsed.data.mimeType,
        bytes
      );
      if (!asset) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
      collab.broadcastEvent(asset.artifactId, "asset_updated");
      return c.json({ asset }, 201);
    } catch (err) {
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  authed.delete("/assets/:assetId", (c) => {
    const removed = repo.deleteAsset(c.req.param("assetId"));
    if (!removed) return apiError(c, 404, "NOT_FOUND", "Asset not found");
    collab.broadcastEvent(removed.artifactId, "asset_updated");
    return c.json({ ok: true });
  });

  // -------------------- Artifact-Scoped KV --------------------

  authed.get("/artifacts/:id/kv", (c) => {
    if (!repo.findArtifactRow(c.req.param("id"))) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    return c.json({ entries: repo.listKv(c.req.param("id")) });
  });

  authed.get("/artifacts/:id/kv/:key", (c) => {
    if (!repo.findArtifactRow(c.req.param("id"))) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const res = repo.getKv(c.req.param("id"), c.req.param("key"));
    return c.json({ key: c.req.param("key"), found: res.found, value: res.found ? res.value : null });
  });

  authed.put("/artifacts/:id/kv/:key", async (c) => {
    const row = repo.findArtifactRow(c.req.param("id"));
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const body = await c.req.json().catch(() => null);
    if (body === null || typeof body !== "object" || !("value" in body)) {
      return apiError(c, 400, "VALIDATION_ERROR", 'Send JSON like { "value": ... }');
    }
    try {
      const entry = repo.setKv(row.id, c.req.param("key"), body.value);
      collab.broadcastEvent(row.id, "kv_updated");
      return c.json({ entry });
    } catch (err) {
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  authed.delete("/artifacts/:id/kv/:key", (c) => {
    const row = repo.findArtifactRow(c.req.param("id"));
    if (!row) return apiError(c, 404, "NOT_FOUND", "Artifact not found");
    const deleted = repo.deleteKv(row.id, c.req.param("key"));
    if (deleted) collab.broadcastEvent(row.id, "kv_updated");
    return c.json({ deleted });
  });

  api.route("/api", authed);

  return api;
}
