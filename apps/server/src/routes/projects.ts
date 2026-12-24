import { Hono } from "hono";
import { z } from "zod";
import { CreateProjectInputSchema, UpdateProjectInputSchema, type ProjectFile } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import { ConflictError } from "../db/errors.js";
import type { AtelierRepository } from "../db/repository.js";
import type { ArtifactEventBus } from "../collab/events.js";
import type { CollabHub } from "../collab/rooms.js";
import { apiError, uploadBytes, uploadedFiles, zodError } from "./http.js";

/** `/api/projects/*`. Mounted behind owner auth by the main router. */
export function createProjectRouter(
  repo: AtelierRepository,
  collab: CollabHub,
  events: ArtifactEventBus,
  config: AtelierConfig
): Hono {
  const router = new Hono();
  const { projects } = repo;

  /** Open studios of every artifact in the project re-render with the new shared files. */
  const notifyFilesChanged = (slug: string) => {
    for (const a of repo.listArtifacts({ project: slug })) collab.broadcastEvent(a.id, "asset_updated");
    events.pingWorkspace();
  };

  router.get("/", (c) => c.json({ projects: projects.list() }));

  router.post("/", async (c) => {
    const parsed = CreateProjectInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return zodError(c, parsed.error);
    try {
      const project = projects.create(parsed.data);
      events.pingWorkspace();
      return c.json({ project }, 201);
    } catch (err) {
      if (err instanceof ConflictError) return apiError(c, 409, "CONFLICT", err.message);
      throw err;
    }
  });

  router.get("/:slug", (c) => {
    const project = projects.get(c.req.param("slug"));
    if (!project) return apiError(c, 404, "NOT_FOUND", "Project not found");
    return c.json({ project, files: projects.listFiles(project.slug) });
  });

  router.patch("/:slug", async (c) => {
    const parsed = UpdateProjectInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return zodError(c, parsed.error);
    const project = projects.update(c.req.param("slug"), parsed.data);
    if (!project) return apiError(c, 404, "NOT_FOUND", "Project not found");
    events.pingWorkspace();
    return c.json({ project });
  });

  router.delete("/:slug", (c) => {
    if (!projects.delete(c.req.param("slug"))) return apiError(c, 404, "NOT_FOUND", "Project not found");
    events.pingWorkspace();
    return c.json({ ok: true });
  });

  router.post("/:slug/files", async (c) => {
    const slug = projects.resolveSlug(c.req.param("slug"));
    if (!slug) return apiError(c, 404, "NOT_FOUND", "Project not found");
    if (Number(c.req.header("content-length") ?? 0) > config.maxAssetBytes * 1.4) {
      return apiError(c, 413, "TOO_LARGE", "Upload is too large; send fewer files at once");
    }
    try {
      if ((c.req.header("content-type") ?? "").includes("multipart/form-data")) {
        const form = await c.req.formData();
        const text = (name: string) => {
          const value = form.get(name);
          return typeof value === "string" ? value.trim() : "";
        };
        const uploads = uploadedFiles(form);
        if (uploads.length === 0) return apiError(c, 400, "BAD_REQUEST", "Expected multipart field `file`");
        const path = text("path");
        if (path && uploads.length > 1) {
          return apiError(c, 400, "BAD_REQUEST", "`path` names a single file; use `prefix` for several");
        }
        const prefix = text("prefix").replace(/\/+$/, "");
        const author = text("authorLabel").slice(0, 80) || "You";
        const files: ProjectFile[] = [];
        const failed: Array<{ path: string; error: string }> = [];
        for (const upload of uploads) {
          const target = path || [prefix, upload.name || "file.bin"].filter(Boolean).join("/");
          try {
            const bytes = await uploadBytes(upload);
            files.push(projects.putFile(slug, target, bytes, author, upload.type || undefined));
          } catch (err) {
            failed.push({ path: target, error: err instanceof Error ? err.message : String(err) });
          }
        }
        if (files.length > 0) notifyFilesChanged(slug);
        if (failed.length > 0) {
          const [first] = failed;
          return c.json(
            { error: `${first!.path}: ${first!.error}`, code: "BAD_REQUEST", files, failed },
            400
          );
        }
        return c.json({ file: files[0], files }, 201);
      }
      const parsed = z
        .object({
          path: z.string().min(1),
          content: z.string().optional(),
          base64: z.string().optional(),
          mimeType: z.string().optional(),
          authorLabel: z.string().max(80).default("You"),
        })
        .refine((b) => b.content !== undefined || b.base64 !== undefined, "Provide `content` or `base64`")
        .safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return zodError(c, parsed.error);
      const { path, content, base64, mimeType, authorLabel } = parsed.data;
      const bytes = new Uint8Array(
        content !== undefined ? Buffer.from(content, "utf8") : Buffer.from(base64!, "base64")
      );
      const file = projects.putFile(slug, path, bytes, authorLabel, mimeType);
      notifyFilesChanged(slug);
      return c.json({ file }, 201);
    } catch (err) {
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  router.delete("/:slug/files/:path{.+}", (c) => {
    const slug = projects.resolveSlug(c.req.param("slug"));
    if (!slug || !projects.deleteFile(slug, c.req.param("path"))) {
      return apiError(c, 404, "NOT_FOUND", "File not found");
    }
    notifyFilesChanged(slug);
    return c.json({ ok: true });
  });

  return router;
}
