import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  SlugSchema,
  normalizeFilePath,
  type CreateProjectInput,
  type ProjectFile,
  type ProjectSummary,
  type UpdateProjectInput,
} from "@atelier/shared";
import { ConflictError } from "./errors.js";
import { inferMimeFromFilename } from "./mime.js";

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
}

interface ProjectFileRow {
  id: string;
  project_id: string;
  path: string;
  mime_type: string;
  is_text: number;
  byte_size: number;
  sha256: string;
  access_token: string;
  author_label: string;
  updated_at: string;
}

const TEXT_EXTENSIONS = new Set(
  (
    ".ts .tsx .js .jsx .mjs .cjs .json .jsonl .css .html .htm .md .mdx .txt .csv .tsv .svg .mmd .xml " +
    ".yaml .yml .toml .ini .py .sh .sql .rs .go .c .h .cpp .hpp .java .rb .glsl .vert .frag .log .obj .gltf"
  ).split(" ")
);

function nowIso(): string {
  return new Date().toISOString();
}

export function slugifyName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56)
    .replace(/-+$/, "");
  return base.length >= 2 ? base : `project-${randomBytes(3).toString("hex")}`;
}

/**
 * Projects group artifacts and own files that every artifact inside can use as `@project/<path>`.
 * `artifacts.project` stores the project's stable slug, so renaming a project never breaks agents.
 */
export class ProjectStore {
  constructor(
    private readonly db: Database,
    private readonly blobsDir: string,
    private readonly maxFileBytes: number
  ) {
    mkdirSync(this.blobsDir, { recursive: true });
    this.adoptLegacyProjectStrings();
  }

  /** Before v0.1.0 `artifacts.project` was a free-form label; give each one a real project. */
  private adoptLegacyProjectStrings(): void {
    const rows = this.db
      .query<{ project: string }, []>(
        `SELECT DISTINCT project FROM artifacts
         WHERE project IS NOT NULL AND project NOT IN (SELECT slug FROM projects)`
      )
      .all();
    for (const { project } of rows) {
      const slug = project.trim() ? this.ensure(project) : null;
      if (slug !== project) {
        this.db.query(`UPDATE artifacts SET project = ? WHERE project = ?`).run(slug, project);
      }
      // Date the project by its work, not by the moment of the upgrade.
      this.db
        .query(
          `UPDATE projects SET (created_at, updated_at) =
             (SELECT MIN(created_at), MAX(updated_at) FROM artifacts WHERE project = projects.slug)
           WHERE slug = ?`
        )
        .run(slug);
    }
  }

  private findRow(slugOrName: string): ProjectRow | null {
    const key = slugOrName.trim();
    return (
      this.db
        .query<ProjectRow, [string, string, string, string]>(
          `SELECT * FROM projects WHERE id = ? OR slug = LOWER(?) OR LOWER(name) = LOWER(?)
           ORDER BY slug = LOWER(?) DESC LIMIT 1`
        )
        .get(key, key, key, key) ?? null
    );
  }

  /** Accepts a slug, id, or display name. Returns null when no such project exists. */
  resolveSlug(slugOrName: string): string | null {
    const row = this.findRow(slugOrName);
    if (row) return row.slug;
    // Agents keep using the name they were given, so a renamed project still answers to its first one.
    const former = this.findRow(slugifyName(slugOrName));
    return former && slugifyName(former.name) !== former.slug ? former.slug : null;
  }

  /** Like `resolveSlug`, but creates the project on first use (agents just pass a name). */
  ensure(slugOrName: string): string {
    return this.resolveSlug(slugOrName) ?? this.create({ name: slugOrName.trim() }).slug;
  }

  create(input: CreateProjectInput): ProjectSummary {
    let slug = input.slug ? SlugSchema.parse(input.slug).toLowerCase() : slugifyName(input.name);
    const taken = this.db.query(`SELECT 1 FROM projects WHERE slug = ?`).get(slug);
    if (taken && input.slug) throw new ConflictError(`Project "${slug}" already exists.`);
    if (taken) slug = `${slug}-${randomBytes(2).toString("hex")}`;
    const ts = nowIso();
    this.db
      .query(
        `INSERT INTO projects (id, slug, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(`prj_${randomBytes(8).toString("hex")}`, slug, input.name, input.description ?? "", ts, ts);
    return this.get(slug)!;
  }

  list(): ProjectSummary[] {
    return this.db
      .query<
        ProjectRow & { artifact_count: number; file_count: number; open_count: number; touched_at: string },
        []
      >(
        `SELECT p.*,
           (SELECT COUNT(*) FROM artifacts a WHERE a.project = p.slug AND a.deleted_at IS NULL) AS artifact_count,
           (SELECT COUNT(*) FROM project_files f WHERE f.project_id = p.id) AS file_count,
           (SELECT COUNT(*) FROM annotations n JOIN artifacts a ON a.id = n.artifact_id
             WHERE a.project = p.slug AND a.deleted_at IS NULL AND n.status = 'open') AS open_count,
           MAX(p.updated_at, COALESCE(
             (SELECT MAX(a.updated_at) FROM artifacts a WHERE a.project = p.slug AND a.deleted_at IS NULL), ''
           )) AS touched_at
         FROM projects p ORDER BY touched_at DESC`
      )
      .all()
      .map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        artifactCount: r.artifact_count,
        fileCount: r.file_count,
        openAnnotationCount: r.open_count,
        createdAt: r.created_at,
        updatedAt: r.touched_at,
      }));
  }

  get(slugOrName: string): ProjectSummary | null {
    const row = this.findRow(slugOrName);
    return row ? (this.list().find((p) => p.id === row.id) ?? null) : null;
  }

  update(slugOrName: string, input: UpdateProjectInput): ProjectSummary | null {
    const row = this.findRow(slugOrName);
    if (!row) return null;
    this.db
      .query(`UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?`)
      .run(input.name ?? row.name, input.description ?? row.description, nowIso(), row.id);
    return this.get(row.slug);
  }

  /** Removes the project and its shared files. Its artifacts are kept and become unfiled. */
  delete(slugOrName: string): { slug: string } | null {
    const row = this.findRow(slugOrName);
    if (!row) return null;
    this.db.transaction(() => {
      this.db.query(`UPDATE artifacts SET project = NULL WHERE project = ?`).run(row.slug);
      this.db.query(`DELETE FROM projects WHERE id = ?`).run(row.id);
    })();
    return { slug: row.slug };
  }

  // -------------------- Shared files --------------------

  private mapFile(row: ProjectFileRow): ProjectFile {
    const name = row.path.split("/").pop()!;
    return {
      id: row.id,
      path: row.path,
      mimeType: row.mime_type,
      byteSize: row.byte_size,
      sha256: row.sha256,
      isText: row.is_text === 1,
      url: `/blob/${row.access_token}/${encodeURIComponent(name)}`,
      authorLabel: row.author_label,
      updatedAt: row.updated_at,
    };
  }

  private fileRows(slugOrName: string): ProjectFileRow[] {
    return this.db
      .query<ProjectFileRow, [string]>(
        `SELECT f.* FROM project_files f JOIN projects p ON p.id = f.project_id
         WHERE p.slug = ? ORDER BY f.path`
      )
      .all(this.resolveSlug(slugOrName) ?? slugOrName);
  }

  listFiles(slugOrName: string): ProjectFile[] {
    return this.fileRows(slugOrName).map((r) => this.mapFile(r));
  }

  putFile(slugOrName: string, path: string, bytes: Uint8Array, authorLabel: string, mimeType?: string): ProjectFile {
    const project = this.findRow(this.resolveSlug(slugOrName) ?? slugOrName);
    if (!project) throw new Error(`Project not found: ${slugOrName}`);
    if (bytes.byteLength > this.maxFileBytes) {
      throw new Error(
        `File exceeds maximum allowed size (${Math.round(this.maxFileBytes / (1024 * 1024))}MB)`
      );
    }
    const cleanPath = normalizeFilePath(path).replace(/^@project\//, "");
    const isText = TEXT_EXTENSIONS.has(extname(cleanPath).toLowerCase());
    // Browsers report `.ts` as video/mp2t, so known text extensions win over the provided type.
    const inferred = inferMimeFromFilename(cleanPath, isText ? undefined : mimeType);
    const mime = isText && inferred === "application/octet-stream" ? "text/plain" : inferred;
    const sha = createHash("sha256").update(bytes).digest("hex");
    const blobPath = join(this.blobsDir, sha);
    if (!existsSync(blobPath)) writeFileSync(blobPath, bytes);

    const ts = nowIso();
    this.db
      .query(
        `INSERT INTO project_files (id, project_id, path, mime_type, is_text, byte_size, sha256, access_token, author_label, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, path) DO UPDATE SET
           mime_type = excluded.mime_type, is_text = excluded.is_text, byte_size = excluded.byte_size,
           sha256 = excluded.sha256, access_token = excluded.access_token,
           author_label = excluded.author_label, updated_at = excluded.updated_at`
      )
      .run(
        `pf_${randomBytes(8).toString("hex")}`,
        project.id,
        cleanPath,
        mime,
        isText ? 1 : 0,
        bytes.byteLength,
        sha,
        randomBytes(16).toString("hex"),
        authorLabel,
        ts
      );
    this.db.query(`UPDATE projects SET updated_at = ? WHERE id = ?`).run(ts, project.id);
    return this.listFiles(project.slug).find((f) => f.path === cleanPath)!;
  }

  readFile(slugOrName: string, path: string): { file: ProjectFile; bytes: Uint8Array } | null {
    const clean = path.replace(/^@project\//, "");
    const row = this.fileRows(slugOrName).find((r) => r.path === clean);
    if (!row) return null;
    const blobPath = join(this.blobsDir, row.sha256);
    if (!existsSync(blobPath)) return null;
    return { file: this.mapFile(row), bytes: new Uint8Array(readFileSync(blobPath)) };
  }

  /** Text contents of every shared source/data file, keyed by path, for the sandbox bundler. */
  readTextFiles(slugOrName: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const row of this.fileRows(slugOrName)) {
      if (row.is_text !== 1) continue;
      const blobPath = join(this.blobsDir, row.sha256);
      if (existsSync(blobPath)) out[row.path] = readFileSync(blobPath, "utf8");
    }
    return out;
  }

  deleteFile(slugOrName: string, path: string): boolean {
    const clean = path.replace(/^@project\//, "");
    const row = this.fileRows(slugOrName).find((r) => r.path === clean);
    if (!row) return false;
    this.db.query(`DELETE FROM project_files WHERE id = ?`).run(row.id);
    return true;
  }

  /** Invalidates outstanding URLs, e.g. after an artifact that exposed them goes private again. */
  rotateFileTokens(slugOrName: string, paths: Iterable<string>): void {
    const wanted = new Set(paths);
    for (const row of this.fileRows(slugOrName)) {
      if (!wanted.has(row.path)) continue;
      this.db
        .query(`UPDATE project_files SET access_token = ? WHERE id = ?`)
        .run(randomBytes(16).toString("hex"), row.id);
    }
  }

  getFileByToken(token: string): { mimeType: string; filename: string; bytes: Uint8Array } | null {
    const row = this.db
      .query<ProjectFileRow, [string]>(`SELECT * FROM project_files WHERE access_token = ?`)
      .get(token);
    if (!row) return null;
    const blobPath = join(this.blobsDir, row.sha256);
    if (!existsSync(blobPath)) return null;
    return {
      mimeType: row.mime_type,
      filename: row.path.split("/").pop()!,
      bytes: new Uint8Array(readFileSync(blobPath)),
    };
  }
}
