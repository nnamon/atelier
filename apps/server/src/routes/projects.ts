import { Hono, type Context } from "hono";
import { z } from "zod";
import { CreateProjectInputSchema, UpdateProjectInputSchema, type ProjectFile } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import { ConflictError } from "../db/errors.js";
import type { AtelierRepository } from "../db/repository.js";
import type { ArtifactEventBus } from "../collab/events.js";
import type { CollabHub } from "../collab/rooms.js";
import { rawFileResponse, readZip } from "./uploads.js";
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

  interface Upload {
    path: string;
    mimeType?: string;
    bytes: () => Uint8Array | Promise<Uint8Array>;
  }

  /** Saves what it can and names what it could not, so one bad file never loses the rest. */
  const storeUploads = async (c: Context, slug: string, uploads: Upload[], author: string) => {
    const files: ProjectFile[] = [];
    const failed: Array<{ path: string; error: string }> = [];
    for (const { path, mimeType, bytes } of uploads) {
      try {
        files.push(projects.putFile(slug, path, await bytes(), author, mimeType));
      } catch (err) {
        failed.push({ path, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (files.length > 0) notifyFilesChanged(slug);
    if (failed.length > 0) {
      const [first] = failed;
      return c.json({ error: `${first!.path}: ${first!.error}`, code: "BAD_REQUEST", files, failed }, 400);
    }
    return c.json({ file: files[0], files }, 201);
  };

  const under = (prefix: string | undefined, path: string) =>
    [(prefix ?? "").trim().replace(/\/+$/, ""), path].filter(Boolean).join("/");

  const tooLarge = (c: Context) =>
    Number(c.req.header("content-length") ?? 0) > config.maxAssetBytes * 1.4
      ? apiError(c, 413, "TOO_LARGE", "Upload is too large; send fewer files at once")
      : null;

  /** Uploads create the project when needed, as the MCP tool and `create_artifact` do. */
  router.post("/:slug/files", async (c) => {
    const refused = tooLarge(c);
    if (refused) return refused;
    const contentType = c.req.header("content-type") ?? "";
    try {
      if (contentType.includes("multipart/form-data")) {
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
        return await storeUploads(
          c,
          projects.ensure(c.req.param("slug")),
          uploads.map((file) => ({
            path: path || under(text("prefix"), file.name || "file.bin"),
            mimeType: file.type || undefined,
            bytes: () => uploadBytes(file),
          })),
          text("authorLabel").slice(0, 80) || "You"
        );
      }
      if (contentType.includes("application/zip")) {
        const entries = readZip(new Uint8Array(await c.req.arrayBuffer()));
        if (entries.length === 0) return apiError(c, 400, "BAD_REQUEST", "The zip has no files");
        return await storeUploads(
          c,
          projects.ensure(c.req.param("slug")),
          entries.map((e) => ({ path: under(c.req.query("prefix"), e.path), bytes: () => e.bytes })),
          (c.req.query("authorLabel") ?? "Agent").slice(0, 80)
        );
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
      const bytes = () =>
        new Uint8Array(content !== undefined ? Buffer.from(content, "utf8") : Buffer.from(base64!, "base64"));
      return await storeUploads(c, projects.ensure(c.req.param("slug")), [{ path, mimeType, bytes }], authorLabel);
    } catch (err) {
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  /** `curl -T logo.png …/files/brand/`: stores one file from the raw request body. */
  router.put("/:slug/files/:path{.+}", async (c) => {
    const refused = tooLarge(c);
    if (refused) return refused;
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    try {
      return await storeUploads(
        c,
        projects.ensure(c.req.param("slug")),
        [{ path: c.req.param("path"), bytes: () => bytes }],
        (c.req.query("authorLabel") ?? "Agent").slice(0, 80)
      );
    } catch (err) {
      return apiError(c, 400, "BAD_REQUEST", err instanceof Error ? err.message : String(err));
    }
  });

  router.get("/:slug/files/:path{.+}", (c) => {
    const found = projects.readFile(c.req.param("slug"), c.req.param("path"));
    if (!found) return apiError(c, 404, "NOT_FOUND", "File not found");
    return rawFileResponse(found.file.path, found.file.mimeType, found.bytes);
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
