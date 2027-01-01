import { Hono, type Context } from "hono";
import { z } from "zod";
import { AuthorLabelSchema, CreateProjectInputSchema, UpdateProjectInputSchema, type ProjectFile } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";
import { syncBlobs } from "../db/blobs.js";
import { ConflictError, describeError } from "../db/errors.js";
import type { AtelierRepository } from "../db/repository.js";
import type { ArtifactEventBus } from "../collab/events.js";
import type { CollabHub } from "../collab/rooms.js";
import { readZip } from "../zip.js";
import { apiError, saveError, zodError } from "./http.js";
import { serveFile } from "./serve.js";
import { readForm } from "./uploads.js";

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
        failed.push({ path, error: describeError(err) });
      }
      // There can be thousands, and others are waiting.
      await new Promise(setImmediate);
    }
    await syncBlobs(config.blobsDir);
    if (files.length > 0) notifyFilesChanged(slug);
    if (failed.length > 0) {
      const [first] = failed;
      return c.json({ error: `${first!.path}: ${first!.error}`, code: "BAD_REQUEST", files, failed }, 400);
    }
    return c.json({ file: files[0], files }, 201);
  };

  const under = (prefix: string | undefined, path: string) =>
    [(prefix ?? "").trim().replace(/\/+$/, ""), path].filter(Boolean).join("/");

  /** Uploads create the project when needed, as the MCP tool and `create_artifact` do. */
  router.post("/:slug/files", async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    try {
      if (contentType.includes("multipart/form-data")) {
        const { fields, files } = await readForm(c);
        if (files.length === 0) return apiError(c, 400, "BAD_REQUEST", "Expected multipart field `file`");
        const path = fields.path?.trim();
        if (path && files.length > 1) {
          return apiError(c, 400, "BAD_REQUEST", "`path` names a single file; use `prefix` for several");
        }
        return await storeUploads(
          c,
          projects.ensure(c.req.param("slug")),
          files.map(({ name, mimeType, bytes }) => ({
            path: path || under(fields.prefix, name || "file.bin"),
            mimeType,
            bytes: () => bytes,
          })),
          fields.authorLabel?.trim().slice(0, 80) || "You"
        );
      }
      if (contentType.includes("application/zip")) {
        const entries = readZip(new Uint8Array(await c.req.arrayBuffer()));
        if (entries.length === 0) return apiError(c, 400, "BAD_REQUEST", "The zip has no files");
        return await storeUploads(
          c,
          projects.ensure(c.req.param("slug")),
          entries.map(({ path, bytes }) => ({ path: under(c.req.query("prefix"), path), bytes })),
          (c.req.query("authorLabel") ?? "Agent").slice(0, 80)
        );
      }
      const parsed = z
        .object({
          path: z.string().min(1),
          content: z.string().optional(),
          base64: z.string().optional(),
          mimeType: z.string().optional(),
          authorLabel: AuthorLabelSchema.default("You"),
        })
        .refine((b) => b.content !== undefined || b.base64 !== undefined, "Provide `content` or `base64`")
        .safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return zodError(c, parsed.error);
      const { path, content, base64, mimeType, authorLabel } = parsed.data;
      const bytes = () =>
        new Uint8Array(content !== undefined ? Buffer.from(content, "utf8") : Buffer.from(base64!, "base64"));
      return await storeUploads(c, projects.ensure(c.req.param("slug")), [{ path, mimeType, bytes }], authorLabel);
    } catch (err) {
      return saveError(c, err);
    }
  });

  /** `curl -T logo.png …/files/brand/`: stores one file from the raw request body. */
  router.put("/:slug/files/:path{.+}", async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    try {
      return await storeUploads(
        c,
        projects.ensure(c.req.param("slug")),
        [{ path: c.req.param("path"), bytes: () => bytes }],
        (c.req.query("authorLabel") ?? "Agent").slice(0, 80)
      );
    } catch (err) {
      return saveError(c, err);
    }
  });

  router.get("/:slug/files/:path{.+}", (c) => {
    const file = projects.findFile(c.req.param("slug"), c.req.param("path"));
    return file ? serveFile(c, file, "private, no-cache", false) : apiError(c, 404, "NOT_FOUND", "File not found");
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
