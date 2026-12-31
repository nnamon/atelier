import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  DEFAULT_ENTRY_FILE,
  SlugSchema,
  computeTreeDiff,
  formatFeedbackPrompt,
  hasSameFiles,
  normalizeFilePath,
  normalizeText,
  type AnnotationAnchor,
  type AnnotationReply,
  type AnnotationThread,
  type ArtifactDetail,
  type ArtifactKind,
  type ArtifactSummary,
  type AssetItem,
  type AuthorType,
  type Backlink,
  type ActivityItem,
  type InboxThread,
  type CreateAnnotationInput,
  type CreateArtifactInput,
  type CreateFeedbackDispatchInput,
  type FeedbackDispatch,
  type KvEntry,
  type PatchArtifactInput,
  type ReplyAnnotationInput,
  type ResolveAnnotationInput,
  type RevisionSummary,
  type SetShareInput,
  type TreeDiff,
  type UpdateArtifactInput,
  type Visibility,
} from "@atelier/shared";

import { storeBlob } from "./blobs.js";
import { CollabDocStore } from "./collabDocs.js";
import { inferEntry, withContent } from "./entry.js";
import { ConflictError, OverwriteError, PatchConflictError, VersionConflictError } from "./errors.js";
import { inferMimeFromFilename } from "./mime.js";
import { PreviewStore, type PreviewWanted, type Theme } from "./previews.js";
import { ProjectStore } from "./projects.js";
import { undoneBy, type PersonalEdit } from "./overwrites.js";
import { extractArtifactLinks, referencedProjectPaths, searchableText } from "./references.js";

export { ConflictError, PatchConflictError, inferMimeFromFilename };

const TRASH_RETENTION_DAYS = 30;

const normalizePaths = (files: Record<string, string> = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [normalizeFilePath(path), text]));

/** An artifact row plus the derived columns every summary needs (avoids per-row follow-up queries). */
const SUMMARY_COLUMNS = `a.*,
  (SELECT COUNT(*) FROM annotations n WHERE n.artifact_id = a.id AND n.status = 'open') AS open_count,
  (SELECT json_group_array(json_object('theme', p.theme, 'version', p.version, 'hash', substr(p.sha256, 1, 16)))
     FROM previews p WHERE p.artifact_id = a.id) AS previews_json,
  r.author_type AS last_author_type, r.author_label AS last_author_label`;
const SUMMARY_FROM = `artifacts a LEFT JOIN revisions r ON r.id = a.latest_revision_id`;

interface SummaryRow extends ArtifactRow {
  open_count: number;
  previews_json: string;
  last_author_type: AuthorType | null;
  last_author_label: string | null;
  snippet?: string;
}

interface ArtifactRow {
  id: string;
  slug: string;
  title: string;
  kind: ArtifactKind;
  entry_file: string;
  project: string | null;
  thread_id: string | null;
  tags_json: string;
  visibility: Visibility;
  share_token: string;
  latest_revision_id: string | null;
  latest_version: number;
  starred: number;
  deleted_at: string | null;
  share_history: number;
  created_at: string;
  updated_at: string;
}

interface RevisionRow {
  id: string;
  artifact_id: string;
  version: number;
  parent_revision_id: string | null;
  author_type: AuthorType;
  author_label: string;
  message: string | null;
  manifest_json: string;
  created_at: string;
}

interface AssetRow {
  id: string;
  artifact_id: string;
  filename: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  access_token: string;
  created_at: string;
}

interface AnnotationRow {
  id: string;
  artifact_id: string;
  revision_id: string | null;
  author_type: AuthorType;
  author_label: string;
  status: "open" | "resolved";
  anchor_type: "element" | "text" | "point" | "general";
  anchor_json: string;
  body: string;
  created_at: string;
  resolved_at: string | null;
}

interface ReplyRow {
  id: string;
  annotation_id: string;
  author_type: AuthorType;
  author_label: string;
  body: string;
  created_at: string;
}

interface FeedbackRow {
  id: string;
  artifact_id: string;
  revision_id: string | null;
  thread_id: string | null;
  summary: string | null;
  payload_markdown: string;
  annotation_ids_json: string;
  status: "pending" | "delivered" | "acknowledged";
  created_at: string;
  delivered_at: string | null;
}

const ALLOWED_ASSET_MIME_PREFIXES = [
  "image/",
  "model/",
  "audio/",
  "video/",
  "font/",
  "text/",
  "application/json",
  "application/octet-stream",
  "application/pdf",
  "application/wasm",
];

function uid(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44);
  const suffix = randomBytes(3).toString("hex");
  return base ? `${base}-${suffix}` : `art-${suffix}`;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function nowIso(): string {
  return new Date().toISOString();
}

export class AtelierRepository {
  readonly projects: ProjectStore;
  readonly previews: PreviewStore;
  readonly collabDocs: CollabDocStore;

  constructor(
    private readonly db: Database,
    private readonly blobsDir: string,
    private readonly maxAssetBytes: number
  ) {
    mkdirSync(this.blobsDir, { recursive: true });
    this.projects = new ProjectStore(db, blobsDir, maxAssetBytes);
    this.previews = new PreviewStore(db, blobsDir);
    this.collabDocs = new CollabDocStore(db);
    this.purgeExpiredTrash();
    this.backfillIndexes();
  }

  /** Writes everything `run` writes, or nothing if it throws. */
  transaction<T>(run: () => T): T {
    return this.db.transaction(run)();
  }

  /** Indexes artifacts created before full-text search and backlinks existed. */
  private backfillIndexes(): void {
    const missing = this.db
      .query<{ id: string }, []>(
        `SELECT id FROM artifacts WHERE id NOT IN (SELECT artifact_id FROM artifact_fts)`
      )
      .all();
    for (const { id } of missing) this.reindex(id);
  }

  private reindex(artifactId: string): void {
    const row = this.db
      .query<ArtifactRow & { manifest_json: string | null }, [string]>(
        `SELECT a.*, r.manifest_json FROM ${SUMMARY_FROM} WHERE a.id = ?`
      )
      .get(artifactId);
    if (!row) return;
    const files = this.getFilesFromManifest(JSON.parse(row.manifest_json ?? "{}"));
    this.db.transaction(() => {
      this.db.query(`DELETE FROM artifact_fts WHERE artifact_id = ?`).run(artifactId);
      this.db
        .query(`INSERT INTO artifact_fts (artifact_id, title, slug, tags, body) VALUES (?, ?, ?, ?, ?)`)
        .run(
          artifactId,
          row.title,
          row.slug,
          (JSON.parse(row.tags_json) as string[]).join(" "),
          searchableText(files)
        );
      this.db.query(`DELETE FROM artifact_links WHERE from_id = ?`).run(artifactId);
      for (const slug of extractArtifactLinks(files)) {
        if (slug === row.slug) continue;
        this.db
          .query(`INSERT OR IGNORE INTO artifact_links (from_id, to_slug) VALUES (?, ?)`)
          .run(artifactId, slug);
      }
    })();
  }

  private listBacklinks(row: ArtifactRow): Backlink[] {
    return this.db
      .query<Backlink, [string, string, string]>(
        `SELECT DISTINCT a.slug, a.title, a.kind FROM artifact_links l
         JOIN artifacts a ON a.id = l.from_id
         WHERE a.deleted_at IS NULL AND a.id != ?
           AND (l.to_slug = ? OR l.to_slug IN (SELECT slug FROM slug_aliases WHERE artifact_id = ?))
         ORDER BY a.updated_at DESC LIMIT 50`
      )
      .all(row.id, row.slug.toLowerCase(), row.id);
  }

  private putTextBlob(content: string): string {
    const hash = sha256Text(content);
    const bytes = Buffer.byteLength(content, "utf8");
    this.db
      .query(
        `INSERT OR IGNORE INTO blobs (hash, content, byte_size, created_at) VALUES (?, ?, ?, ?)`
      )
      .run(hash, content, bytes, nowIso());
    return hash;
  }

  private getFilesFromManifest(manifest: Record<string, string>): Record<string, string> {
    const hashes = Object.values(manifest);
    if (hashes.length === 0) return {};
    const placeholders = hashes.map(() => "?").join(",");
    const rows = this.db
      .query<{ hash: string; content: string }, string[]>(
        `SELECT hash, content FROM blobs WHERE hash IN (${placeholders})`
      )
      .all(...hashes);
    const byHash = new Map(rows.map((r) => [r.hash, r.content]));
    const out: Record<string, string> = {};
    for (const [path, hash] of Object.entries(manifest)) {
      out[path] = normalizeText(byHash.get(hash) ?? "");
    }
    return out;
  }

  private createRevisionTx(
    artifactId: string,
    files: Record<string, string>,
    authorType: AuthorType,
    authorLabel: string,
    message?: string | null
  ): RevisionRow {
    const latest = this.db
      .query<{ id: string; version: number }, [string]>(
        `SELECT id, version FROM revisions WHERE artifact_id = ? ORDER BY version DESC LIMIT 1`
      )
      .get(artifactId);

    const nextVersion = (latest?.version ?? 0) + 1;
    const revId = uid("rev");
    const manifest: Record<string, string> = {};
    for (const [rawPath, content] of Object.entries(files)) {
      const cleanPath = normalizeFilePath(rawPath);
      manifest[cleanPath] = this.putTextBlob(normalizeText(content));
    }

    const ts = nowIso();
    this.db
      .query(
        `INSERT INTO revisions (id, artifact_id, version, parent_revision_id, author_type, author_label, message, manifest_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        revId,
        artifactId,
        nextVersion,
        latest?.id ?? null,
        authorType,
        authorLabel,
        message ?? null,
        JSON.stringify(manifest),
        ts
      );

    this.db
      .query(
        `UPDATE artifacts SET latest_revision_id = ?, latest_version = ?, updated_at = ? WHERE id = ?`
      )
      .run(revId, nextVersion, ts, artifactId);

    return {
      id: revId,
      artifact_id: artifactId,
      version: nextVersion,
      parent_revision_id: latest?.id ?? null,
      author_type: authorType,
      author_label: authorLabel,
      message: message ?? null,
      manifest_json: JSON.stringify(manifest),
      created_at: ts,
    };
  }

  private mapRevision(row: RevisionRow): RevisionSummary {
    const manifest = JSON.parse(row.manifest_json) as Record<string, string>;
    return {
      id: row.id,
      artifactId: row.artifact_id,
      version: row.version,
      parentRevisionId: row.parent_revision_id,
      authorType: row.author_type,
      authorLabel: row.author_label,
      message: row.message,
      filePaths: Object.keys(manifest).sort(),
      createdAt: row.created_at,
    };
  }

  private mapAsset(row: AssetRow): AssetItem {
    return {
      id: row.id,
      artifactId: row.artifact_id,
      filename: row.filename,
      mimeType: row.mime_type,
      byteSize: row.byte_size,
      sha256: row.sha256,
      url: `/blob/${row.access_token}/${encodeURIComponent(row.filename)}`,
      createdAt: row.created_at,
    };
  }

  private mapSummary(row: SummaryRow): ArtifactSummary {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      kind: row.kind,
      entryFile: row.entry_file,
      project: row.project,
      threadId: row.thread_id,
      tags: JSON.parse(row.tags_json) as string[],
      visibility: row.visibility,
      latestVersion: row.latest_version,
      openAnnotationCount: row.open_count,
      starred: row.starred === 1,
      deletedAt: row.deleted_at,
      lastAuthorType: row.last_author_type,
      lastAuthorLabel: row.last_author_label,
      previews: (JSON.parse(row.previews_json) as Array<{ theme: Theme; version: number; hash: string }>).map(
        ({ theme, version, hash }) => ({
          theme,
          version,
          url: `/api/artifacts/${row.id}/preview?theme=${theme}&v=${hash}`,
        })
      ),
      ...(row.snippet ? { snippet: row.snippet } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getSummaryRow(id: string): SummaryRow {
    return this.db
      .query<SummaryRow, [string]>(`SELECT ${SUMMARY_COLUMNS} FROM ${SUMMARY_FROM} WHERE a.id = ?`)
      .get(id)!;
  }

  /** Resolves an id, slug, or former slug. Trashed artifacts are treated as gone. */
  findArtifactRow(idOrSlug: string): ArtifactRow | null {
    return (
      this.db
        .query<ArtifactRow, [string, string]>(
          `SELECT * FROM artifacts WHERE (id = ? OR slug = ?) AND deleted_at IS NULL LIMIT 1`
        )
        .get(idOrSlug, idOrSlug) ??
      this.db
        .query<ArtifactRow, [string]>(
          `SELECT a.* FROM slug_aliases s JOIN artifacts a ON a.id = s.artifact_id
           WHERE s.slug = ? AND a.deleted_at IS NULL`
        )
        .get(idOrSlug.toLowerCase()) ??
      null
    );
  }

  /**
   * Public access goes through the current slug only: former slugs must stop working, because
   * changing the slug is how an owner retires a leaked link.
   */
  getPublicArtifact(slug: string, version?: number): ArtifactDetail | null {
    const row = this.db
      .query<ArtifactRow, [string]>(
        `SELECT * FROM artifacts WHERE slug = ? AND deleted_at IS NULL AND visibility != 'private'`
      )
      .get(slug);
    if (!row) return null;
    if (version !== undefined && version !== row.latest_version && row.share_history !== 1) return null;
    return this.getArtifact(row.id, version);
  }

  /** Frees a slug held by something that should no longer own it (a trashed artifact or an alias). */
  private releaseSlug(slug: string): void {
    this.db.query(`DELETE FROM slug_aliases WHERE slug = ?`).run(slug);
    this.db
      .query(`UPDATE artifacts SET slug = ? WHERE slug = ? AND deleted_at IS NOT NULL`)
      .run(`${slug.slice(0, 50)}-old-${randomBytes(3).toString("hex")}`, slug);
  }

  createArtifact(input: CreateArtifactInput): ArtifactDetail {
    const id = uid("art");
    const slug = input.slug ? SlugSchema.parse(input.slug).toLowerCase() : slugify(input.title);
    const contentFile = input.entryFile ? normalizeFilePath(input.entryFile) : DEFAULT_ENTRY_FILE[input.kind ?? "html"];
    const files = withContent(normalizePaths(input.files), contentFile, input.content);
    if (Object.keys(files).length === 0) throw new Error("Either `files` or `content` must be provided");
    const inferred = inferEntry(Object.keys(files), input.kind);
    const entryFile = input.entryFile || input.content !== undefined ? contentFile : (inferred?.entryFile ?? Object.keys(files)[0]!);
    if (files[entryFile] === undefined) {
      throw new Error(`entryFile "${entryFile}" is not one of the files: ${Object.keys(files).join(", ")}`);
    }
    const kind = input.kind ?? inferEntry([entryFile])?.kind ?? "html";

    const ts = nowIso();
    const shareToken = randomBytes(12).toString("hex");

    const project = input.project?.trim() ? this.projects.ensure(input.project) : null;

    const tx = this.db.transaction(() => {
      this.releaseSlug(slug);
      try {
        this.db
          .query(
            `INSERT INTO artifacts (id, slug, title, kind, entry_file, project, thread_id, tags_json, visibility, share_token, latest_revision_id, latest_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)`
          )
          .run(
            id,
            slug,
            input.title,
            kind,
            entryFile,
            project,
            input.threadId ?? null,
            JSON.stringify(input.tags ?? []),
            input.visibility,
            shareToken,
            ts,
            ts
          );
      } catch (err) {
        if (err instanceof Error && err.message.includes("UNIQUE constraint failed: artifacts.slug")) {
          throw new ConflictError(`Slug "${slug}" is already in use. Update that artifact instead, or choose another slug.`);
        }
        throw err;
      }

      this.createRevisionTx(
        id,
        files,
        input.authorType,
        input.authorLabel,
        input.message ?? "Initial version"
      );
    });
    tx();
    this.reindex(id);

    return this.getArtifact(id)!;
  }

  getArtifact(idOrSlug: string, version?: number): ArtifactDetail | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;

    const revRows = this.db
      .query<RevisionRow, [string]>(
        `SELECT * FROM revisions WHERE artifact_id = ? ORDER BY version DESC`
      )
      .all(row.id);

    const targetRev =
      version !== undefined
        ? revRows.find((r) => r.version === version)
        : revRows[0];

    if (!targetRev) return null;

    const manifest = JSON.parse(targetRev.manifest_json) as Record<string, string>;
    const files = this.getFilesFromManifest(manifest);
    const assets = this.listAssets(row.id);

    return {
      ...this.mapSummary(this.getSummaryRow(row.id)),
      latestRevisionId: row.latest_revision_id ?? targetRev.id,
      latestVersion: row.latest_version,
      viewingVersion: targetRev.version,
      files,
      revisions: revRows.map((r) => this.mapRevision(r)),
      assets,
      projectFiles: row.project ? this.projects.listFiles(row.project) : [],
      backlinks: this.listBacklinks(row),
      shareHistory: row.share_history === 1,
    };
  }

  listArtifacts(filter?: {
    project?: string;
    threadId?: string;
    kind?: ArtifactKind;
    query?: string;
    visibility?: Visibility;
    starred?: boolean;
    trashed?: boolean;
    limit?: number;
  }): ArtifactSummary[] {
    const clauses: string[] = [filter?.trashed ? "a.deleted_at IS NOT NULL" : "a.deleted_at IS NULL"];
    const params: (string | number)[] = [];
    const where = (clause: string, ...values: (string | number)[]) => {
      clauses.push(clause);
      params.push(...values);
    };

    if (filter?.project) {
      where("a.project = ?", this.projects.resolveSlug(filter.project) ?? filter.project);
    }
    if (filter?.threadId) where("a.thread_id = ?", filter.threadId);
    if (filter?.kind) where("a.kind = ?", filter.kind);
    if (filter?.visibility) where("a.visibility = ?", filter.visibility);
    if (filter?.starred) where("a.starred = 1");

    const limit = Math.min(Math.max(filter?.limit ?? 500, 1), 1000);
    const terms = (filter?.query ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8);

    // The trigram index needs three characters per term; shorter queries match title/slug/tags.
    if (terms.length > 0 && terms.every((t) => [...t].length >= 3)) {
      const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(" ");
      return this.db
        .query<SummaryRow, (string | number)[]>(
          `SELECT ${SUMMARY_COLUMNS},
             snippet(artifact_fts, 4, char(1), char(2), '…', 64) AS snippet
           FROM artifact_fts JOIN artifacts a ON a.id = artifact_fts.artifact_id
           LEFT JOIN revisions r ON r.id = a.latest_revision_id
           WHERE artifact_fts MATCH ? AND ${clauses.join(" AND ")}
           ORDER BY bm25(artifact_fts, 0, 12, 6, 6, 1), a.updated_at DESC LIMIT ?`
        )
        .all(match, ...params, limit)
        .map((r) => this.mapSummary(r));
    }
    for (const term of terms) {
      const like = `%${term.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      where(
        `(LOWER(a.title) LIKE ? ESCAPE '\\' OR LOWER(a.slug) LIKE ? ESCAPE '\\' OR LOWER(a.tags_json) LIKE ? ESCAPE '\\')`,
        like,
        like,
        like
      );
    }

    return this.db
      .query<SummaryRow, (string | number)[]>(
        `SELECT ${SUMMARY_COLUMNS} FROM ${SUMMARY_FROM} WHERE ${clauses.join(" AND ")}
         ORDER BY ${filter?.trashed ? "a.deleted_at" : "a.updated_at"} DESC LIMIT ?`
      )
      .all(...params, limit)
      .map((r) => this.mapSummary(r));
  }

  updateArtifact(
    idOrSlug: string,
    input: UpdateArtifactInput
  ): { artifact: ArtifactDetail; createdRevision: boolean } | null {
    const existing = this.getArtifact(idOrSlug);
    if (!existing) return null;
    if (input.ifVersion !== undefined && input.ifVersion !== existing.latestVersion) {
      throw new VersionConflictError(input.ifVersion, existing.latestVersion);
    }

    const nextProject =
      input.project === undefined
        ? existing.project
        : input.project?.trim()
          ? this.projects.ensure(input.project)
          : null;
    let createdRevision = false;
    const tx = this.db.transaction(() => {
      const ts = nowIso();
      const nextTitle = input.title ?? existing.title;
      const nextKind = input.kind ?? existing.kind;
      const nextThread = input.threadId === undefined ? existing.threadId : input.threadId;
      const nextTags = input.tags ?? existing.tags;

      const hasFileChanges = Boolean(
        input.files ||
          input.content !== undefined ||
          input.deleteFiles?.length ||
          input.replaceAll
      );
      const isStarOnly =
        input.starred !== undefined &&
        !hasFileChanges &&
        [input.title, input.kind, input.project, input.threadId, input.tags, input.entryFile].every(
          (v) => v === undefined
        );
      const namedEntry = input.entryFile && normalizeFilePath(input.entryFile);
      const nextFiles: Record<string, string> = {
        ...(input.replaceAll ? {} : existing.files),
        ...withContent(normalizePaths(input.files), namedEntry || existing.entryFile, input.content),
      };
      for (const path of input.deleteFiles ?? []) delete nextFiles[normalizeFilePath(path)];

      if (hasFileChanges && Object.keys(nextFiles).length === 0) {
        throw new Error("Artifact must retain at least one file");
      }

      const nextEntry =
        namedEntry ||
        (nextFiles[existing.entryFile] === undefined && inferEntry(Object.keys(nextFiles), nextKind)?.entryFile) ||
        existing.entryFile;
      if (nextFiles[nextEntry] === undefined) {
        throw new Error(`entryFile "${nextEntry}" is not one of the files: ${Object.keys(nextFiles).join(", ")}`);
      }
      if (hasFileChanges && input.authorType === "agent" && input.ifVersion === undefined) {
        const undone = undoneBy(nextFiles, existing.files, this.personalEdits(existing.id));
        if (undone.length > 0) throw new OverwriteError(undone, existing.latestVersion);
      }

      this.db
        .query(
          `UPDATE artifacts SET title = ?, kind = ?, entry_file = ?, project = ?, thread_id = ?, tags_json = ?, starred = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          nextTitle,
          nextKind,
          nextEntry,
          nextProject,
          nextThread,
          JSON.stringify(nextTags),
          (input.starred ?? existing.starred) ? 1 : 0,
          // Starring is a bookmark, not an edit; it must not reshuffle "recently updated".
          isStarOnly ? existing.updatedAt : ts,
          existing.id
        );

      if (hasFileChanges) {
        this.createRevisionTx(
          existing.id,
          nextFiles,
          input.authorType,
          input.authorLabel,
          input.message ?? "Updated files"
        );
        createdRevision = true;
      }
    });
    tx();
    this.reindex(existing.id);

    const updated = this.getArtifact(existing.id);
    return updated ? { artifact: updated, createdRevision } : null;
  }

  /** What people did between the versions that agents wrote, the latest first. */
  private *personalEdits(artifactId: string): Generator<PersonalEdit> {
    const rows = this.db
      .query<{ author_type: AuthorType; manifest_json: string }, [string]>(
        `SELECT author_type, manifest_json FROM revisions WHERE artifact_id = ? ORDER BY version DESC`
      )
      .all(artifactId);
    const manifest = (row: { manifest_json: string }) => JSON.parse(row.manifest_json) as Record<string, string>;
    for (let last = 0; last < rows.length; last++) {
      if (rows[last]!.author_type !== "human") continue;
      let first = last;
      while (rows[first + 1]?.author_type === "human") first++;
      // Nobody can have a copy that is older than the first version.
      const [after, before] = [manifest(rows[last]!), manifest(rows[first + 1] ?? rows[first]!)];
      const changed = (files: Record<string, string>) =>
        Object.fromEntries(Object.entries(files).filter(([path]) => before[path] !== after[path]));
      yield { before: this.getFilesFromManifest(changed(before)), after: this.getFilesFromManifest(changed(after)) };
      last = first;
    }
  }

  patchArtifact(
    idOrSlug: string,
    input: PatchArtifactInput,
    liveFileOverride?: string
  ): { artifact: ArtifactDetail; filePath: string; previousContent: string; nextContent: string } | null {
    const tx = this.db.transaction(() => {
      const existing = this.getArtifact(idOrSlug);
      if (!existing) return null;

      const targetPath = input.filePath ? normalizeFilePath(input.filePath) : existing.entryFile;
      const baseContent = liveFileOverride ?? existing.files[targetPath];
      if (baseContent === undefined) {
        throw new Error(
          `File "${targetPath}" not found. Available files: ${Object.keys(existing.files).join(", ")}`
        );
      }

      let content = baseContent;
      const edits = input.edits.map((e) => ({ ...e, oldStr: normalizeText(e.oldStr), newStr: normalizeText(e.newStr) }));
      for (const edit of edits) {
        if (edit.oldStr === "") {
          throw new Error("Patch `oldStr` cannot be empty; use update_artifact for full replacement.");
        }
        if (edit.replaceAll) {
          if (!content.includes(edit.oldStr)) {
            throw new PatchConflictError(
              `Could not find target text in "${targetPath}". The file may have been edited concurrently.`,
              targetPath,
              content,
              edit.oldStr
            );
          }
          content = content.split(edit.oldStr).join(edit.newStr);
        } else {
          const firstIdx = content.indexOf(edit.oldStr);
          if (firstIdx === -1) {
            throw new PatchConflictError(
              `Could not find target text in "${targetPath}". The file may have been edited concurrently.`,
              targetPath,
              content,
              edit.oldStr
            );
          }
          const secondIdx = content.indexOf(edit.oldStr, firstIdx + edit.oldStr.length);
          if (secondIdx !== -1) {
            throw new PatchConflictError(
              `Target text appears multiple times in "${targetPath}". Provide more surrounding context or set replaceAll: true.`,
              targetPath,
              content,
              edit.oldStr
            );
          }
          content =
            content.slice(0, firstIdx) + edit.newStr + content.slice(firstIdx + edit.oldStr.length);
        }
      }

      const updatedFiles = { ...existing.files, [targetPath]: content };
      this.createRevisionTx(
        existing.id,
        updatedFiles,
        input.authorType,
        input.authorLabel,
        input.message ?? `Patched ${targetPath}`
      );

      return {
        artifactId: existing.id,
        filePath: targetPath,
        previousContent: baseContent,
        nextContent: content,
      };
    });

    const out = tx();
    if (!out) return null;
    this.reindex(out.artifactId);
    return {
      artifact: this.getArtifact(out.artifactId)!,
      filePath: out.filePath,
      previousContent: out.previousContent,
      nextContent: out.nextContent,
    };
  }

  restoreRevision(
    idOrSlug: string,
    targetVersion: number,
    authorType: AuthorType = "human",
    authorLabel = "Human"
  ): ArtifactDetail | null {
    const tx = this.db.transaction(() => {
      const pinned = this.getArtifact(idOrSlug, targetVersion);
      if (!pinned) return null;
      this.createRevisionTx(
        pinned.id,
        pinned.files,
        authorType,
        authorLabel,
        `Restored v${targetVersion}`
      );
      return pinned.id;
    });
    const artifactId = tx();
    if (!artifactId) return null;
    this.reindex(artifactId);
    return this.getArtifact(artifactId);
  }

  setShare(idOrSlug: string, input: SetShareInput): ArtifactDetail | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;
    const nextSlug = input.slug ? SlugSchema.parse(input.slug).toLowerCase() : row.slug;

    const tx = this.db.transaction(() => {
      if (nextSlug !== row.slug) this.releaseSlug(nextSlug);
      try {
        this.db
          .query(
            `UPDATE artifacts SET visibility = ?, slug = ?, share_history = ?, updated_at = ? WHERE id = ?`
          )
          .run(
            input.visibility,
            nextSlug,
            (input.shareHistory ?? row.share_history === 1) ? 1 : 0,
            nowIso(),
            row.id
          );
        if (nextSlug !== row.slug) {
          this.db
            .query(`INSERT OR REPLACE INTO slug_aliases (slug, artifact_id) VALUES (?, ?)`)
            .run(row.slug, row.id);
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("UNIQUE constraint failed: artifacts.slug")) {
          throw new ConflictError(`Slug "${nextSlug}" is already in use.`);
        }
        throw err;
      }

      // Rotate asset access tokens when revoking visibility back to private so old URLs stop working
      if (row.visibility !== "private" && input.visibility === "private") {
        const assetRows = this.db
          .query<{ id: string }, [string]>(`SELECT id FROM assets WHERE artifact_id = ?`)
          .all(row.id);
        for (const a of assetRows) {
          this.db
            .query(`UPDATE assets SET access_token = ? WHERE id = ?`)
            .run(randomBytes(16).toString("hex"), a.id);
        }
        if (row.project) {
          this.projects.rotateFileTokens(row.project, this.usedProjectPaths(this.getArtifact(row.id)!));
        }
      }
    });
    tx();
    this.reindex(row.id);

    return this.getArtifact(row.id);
  }

  /** Shared project files this artifact actually references. */
  usedProjectPaths(artifact: Pick<ArtifactDetail, "files" | "project" | "projectFiles">): Set<string> {
    if (!artifact.project || artifact.projectFiles.length === 0) return new Set();
    return referencedProjectPaths(
      artifact.files,
      artifact.projectFiles.map((f) => f.path),
      this.projects.readTextFiles(artifact.project)
    );
  }

  /** Whether opening this artifact should give the library a new picture of it. */
  previewWanted(artifact: ArtifactDetail, theme: Theme): PreviewWanted {
    const used = this.usedProjectPaths(artifact);
    const changedAt = [
      ...artifact.assets.map((a) => a.createdAt),
      ...artifact.projectFiles.filter((f) => used.has(f.path)).map((f) => f.updatedAt),
    ].reduce((latest, at) => (at > latest ? at : latest), "");
    return this.previews.wanted(artifact.id, theme, artifact.latestVersion, changedAt);
  }

  /** Copies the latest files and binary assets into a new private artifact (no history or comments). */
  duplicateArtifact(
    idOrSlug: string,
    opts: { title?: string; authorType: AuthorType; authorLabel: string; files?: Record<string, string> }
  ): ArtifactDetail | null {
    const source = this.getArtifact(idOrSlug);
    if (!source) return null;
    const copy = this.createArtifact({
      title: opts.title ?? `${source.title} (copy)`.slice(0, 200),
      kind: source.kind,
      files: opts.files ?? source.files,
      entryFile: source.entryFile,
      project: source.project ?? undefined,
      tags: source.tags,
      visibility: "private",
      authorType: opts.authorType,
      authorLabel: opts.authorLabel,
      message: `Duplicated from ${source.slug} v${source.latestVersion}`,
    });
    for (const asset of this.getAssetBytesList(source.id)) {
      this.uploadAsset(copy.id, asset.filename, asset.mimeType, asset.bytes);
    }
    if (hasSameFiles(copy.files, source.files)) {
      this.previews.copy(source.id, source.latestVersion, copy.id, copy.latestVersion);
    }
    return this.getArtifact(copy.id);
  }

  /** Moves an artifact to Trash. It is purged automatically after 30 days. */
  trashArtifact(idOrSlug: string): { id: string } | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;
    this.db.query(`UPDATE artifacts SET deleted_at = ? WHERE id = ?`).run(nowIso(), row.id);
    return { id: row.id };
  }

  untrashArtifact(idOrSlug: string): ArtifactDetail | null {
    const res = this.db
      .query(`UPDATE artifacts SET deleted_at = NULL WHERE (id = ? OR slug = ?) AND deleted_at IS NOT NULL`)
      .run(idOrSlug, idOrSlug);
    return res.changes > 0 ? this.getArtifact(idOrSlug) : null;
  }

  /** Irreversible. Only artifacts already in Trash can be purged. */
  purgeArtifact(id: string): boolean {
    return this.db.transaction(() => {
      const isTrashed = this.db.query(`SELECT 1 FROM artifacts WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
      if (!isTrashed) return false;
      this.previews.remove(id);
      this.db.query(`DELETE FROM artifacts WHERE id = ?`).run(id);
      this.db.query(`DELETE FROM artifact_fts WHERE artifact_id = ?`).run(id);
      return true;
    })();
  }

  private purgeExpiredTrash(): void {
    const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 86_400_000).toISOString();
    const expired = this.db
      .query<{ id: string }, [string]>(
        `SELECT id FROM artifacts WHERE deleted_at IS NOT NULL AND deleted_at < ?`
      )
      .all(cutoff);
    for (const { id } of expired) this.purgeArtifact(id);
  }

  // -------------------- Workspace-wide Inbox & Activity --------------------

  /** Open comment threads across every artifact, most recently active first. */
  listInbox(limit = 200): InboxThread[] {
    const rows = this.db
      .query<{ id: string; slug: string; title: string; kind: ArtifactKind; project: string | null }, []>(
        `SELECT DISTINCT a.id, a.slug, a.title, a.kind, a.project FROM artifacts a
         JOIN annotations n ON n.artifact_id = a.id AND n.status = 'open'
         WHERE a.deleted_at IS NULL`
      )
      .all();
    const lastTouched = (t: AnnotationThread) => t.replies.at(-1)?.createdAt ?? t.createdAt;
    return rows
      .flatMap((a) =>
        this.listAnnotations(a.id, "open").map((t) => ({
          ...t,
          artifactSlug: a.slug,
          artifactTitle: a.title,
          artifactKind: a.kind,
          project: a.project,
        }))
      )
      .sort((x, y) => lastTouched(y).localeCompare(lastTouched(x)))
      .slice(0, limit);
  }

  listActivity(opts: { project?: string; limit?: number } = {}): ActivityItem[] {
    const project = opts.project ? (this.projects.resolveSlug(opts.project) ?? opts.project) : null;
    return this.db
      .query<
        {
          seq: number;
          type: string;
          artifact_id: string;
          slug: string;
          title: string;
          kind: ArtifactKind;
          project: string | null;
          author_type: AuthorType;
          author_label: string;
          payload_json: string | null;
          created_at: string;
        },
        [string | null, string | null, number]
      >(
        `SELECT e.*, a.slug, a.title, a.kind, a.project FROM events e
         JOIN artifacts a ON a.id = e.artifact_id AND a.deleted_at IS NULL
         WHERE (? IS NULL OR a.project = ?) ORDER BY e.seq DESC LIMIT ?`
      )
      .all(project, project, Math.min(Math.max(opts.limit ?? 60, 1), 300))
      .map((r) => ({
        seq: r.seq,
        type: r.type,
        artifactId: r.artifact_id,
        artifactSlug: r.slug,
        artifactTitle: r.title,
        artifactKind: r.kind,
        project: r.project,
        authorType: r.author_type,
        authorLabel: r.author_label,
        payload: r.payload_json ? (JSON.parse(r.payload_json) as Record<string, unknown>) : undefined,
        createdAt: r.created_at,
      }));
  }

  getDiff(
    idOrSlug: string,
    fromVersion?: number,
    toVersion?: number,
    liveFilesOverride?: Record<string, string>
  ): { fromVersion: number; toVersion: number; diff: TreeDiff } | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;

    const revRows = this.db
      .query<RevisionRow, [string]>(
        `SELECT * FROM revisions WHERE artifact_id = ? ORDER BY version ASC`
      )
      .all(row.id);
    if (revRows.length === 0) return null;

    const latestRev = revRows[revRows.length - 1]!;
    const toRev = toVersion !== undefined ? revRows.find((r) => r.version === toVersion) : latestRev;
    if (!toRev) return null;

    const toIdx = revRows.indexOf(toRev);
    const newFiles =
      liveFilesOverride && toVersion === undefined
        ? liveFilesOverride
        : this.getFilesFromManifest(JSON.parse(toRev.manifest_json));

    if (fromVersion === 0) {
      return {
        fromVersion: 0,
        toVersion: toRev.version,
        diff: computeTreeDiff({}, newFiles),
      };
    }

    let fromRev: RevisionRow | undefined;
    if (fromVersion !== undefined) {
      fromRev = revRows.find((r) => r.version === fromVersion);
      if (!fromRev) return null;
    } else {
      // Check if there are unsaved live edits on top of the latest revision
      const latestFiles = this.getFilesFromManifest(JSON.parse(toRev.manifest_json));
      const hasUnsavedLiveChanges =
        Boolean(liveFilesOverride && toVersion === undefined) &&
        computeTreeDiff(latestFiles, newFiles).files.length > 0;

      // When the latest state is a human edit (committed or unsaved live Yjs), diff
      // against the most recent agent revision so feedback captures all human edits
      // since the agent's last turn. When the latest revision itself is an agent push
      // with no unsaved human edits, diff against its immediate predecessor (v(N-1) -> vN).
      if (hasUnsavedLiveChanges || toRev.author_type === "human") {
        for (let i = revRows.length - 1; i >= 0; i--) {
          const candidate = revRows[i]!;
          if (
            candidate.author_type === "agent" &&
            (hasUnsavedLiveChanges
              ? candidate.version <= toRev.version
              : candidate.version < toRev.version)
          ) {
            fromRev = candidate;
            break;
          }
        }
      }
      if (!fromRev) {
        if (toIdx > 0) {
          fromRev = revRows[toIdx - 1]!;
        } else if (hasUnsavedLiveChanges) {
          fromRev = toRev;
        } else {
          // v1 with no prior revision: diff from empty state so initial creation is inspectable
          return {
            fromVersion: 0,
            toVersion: toRev.version,
            diff: computeTreeDiff({}, newFiles),
          };
        }
      }
    }

    const oldFiles = this.getFilesFromManifest(JSON.parse(fromRev.manifest_json));

    return {
      fromVersion: fromRev.version,
      toVersion: toRev.version,
      diff: computeTreeDiff(oldFiles, newFiles),
    };
  }

  // -------------------- Annotations & Threaded Comments --------------------

  listAnnotations(idOrSlug: string, status?: "open" | "resolved"): AnnotationThread[] {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return [];

    const annRows = status
      ? this.db
          .query<AnnotationRow, [string, string]>(
            `SELECT * FROM annotations WHERE artifact_id = ? AND status = ? ORDER BY created_at ASC`
          )
          .all(row.id, status)
      : this.db
          .query<AnnotationRow, [string]>(
            `SELECT * FROM annotations WHERE artifact_id = ? ORDER BY created_at ASC`
          )
          .all(row.id);

    if (annRows.length === 0) return [];
    const ids = annRows.map((a) => a.id);
    const placeholders = ids.map(() => "?").join(",");
    const replyRows = this.db
      .query<ReplyRow, string[]>(
        `SELECT * FROM annotation_replies WHERE annotation_id IN (${placeholders}) ORDER BY created_at ASC`
      )
      .all(...ids);

    const repliesByAnn = new Map<string, AnnotationReply[]>();
    for (const r of replyRows) {
      const list = repliesByAnn.get(r.annotation_id) ?? [];
      list.push({
        id: r.id,
        annotationId: r.annotation_id,
        authorType: r.author_type,
        authorLabel: r.author_label,
        body: r.body,
        createdAt: r.created_at,
      });
      repliesByAnn.set(r.annotation_id, list);
    }

    return annRows.map((a) => ({
      id: a.id,
      artifactId: a.artifact_id,
      revisionId: a.revision_id,
      authorType: a.author_type,
      authorLabel: a.author_label,
      status: a.status,
      anchor: JSON.parse(a.anchor_json) as AnnotationAnchor,
      body: a.body,
      replies: repliesByAnn.get(a.id) ?? [],
      createdAt: a.created_at,
      resolvedAt: a.resolved_at,
    }));
  }

  createAnnotation(idOrSlug: string, input: CreateAnnotationInput): AnnotationThread | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;

    const id = uid("ann");
    const ts = nowIso();
    this.db
      .query(
        `INSERT INTO annotations (id, artifact_id, revision_id, author_type, author_label, status, anchor_type, anchor_json, body, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL)`
      )
      .run(
        id,
        row.id,
        input.revisionId ?? row.latest_revision_id,
        input.authorType,
        input.authorLabel,
        input.anchor.type,
        JSON.stringify(input.anchor),
        input.body,
        ts
      );

    return this.listAnnotations(row.id).find((a) => a.id === id) ?? null;
  }

  replyAnnotation(annotationId: string, input: ReplyAnnotationInput): AnnotationThread | null {
    const ann = this.db
      .query<AnnotationRow, [string]>(`SELECT * FROM annotations WHERE id = ? LIMIT 1`)
      .get(annotationId);
    if (!ann) return null;

    const replyId = uid("rep");
    this.db
      .query(
        `INSERT INTO annotation_replies (id, annotation_id, author_type, author_label, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(replyId, ann.id, input.authorType, input.authorLabel, input.body, nowIso());

    return this.listAnnotations(ann.artifact_id).find((a) => a.id === ann.id) ?? null;
  }

  resolveAnnotation(annotationId: string, input: ResolveAnnotationInput): AnnotationThread | null {
    const ann = this.db
      .query<AnnotationRow, [string]>(`SELECT * FROM annotations WHERE id = ? LIMIT 1`)
      .get(annotationId);
    if (!ann) return null;

    const ts = nowIso();
    const tx = this.db.transaction(() => {
      this.db
        .query(`UPDATE annotations SET status = ?, resolved_at = ? WHERE id = ?`)
        .run(input.resolved ? "resolved" : "open", input.resolved ? ts : null, ann.id);

      if (input.note?.trim()) {
        this.db
          .query(
            `INSERT INTO annotation_replies (id, annotation_id, author_type, author_label, body, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(uid("rep"), ann.id, input.authorType, input.authorLabel, input.note.trim(), ts);
      }
    });
    tx();

    return this.listAnnotations(ann.artifact_id).find((a) => a.id === ann.id) ?? null;
  }

  deleteAnnotation(annotationId: string): { artifactId: string } | null {
    const ann = this.db
      .query<{ artifact_id: string }, [string]>(`SELECT artifact_id FROM annotations WHERE id = ?`)
      .get(annotationId);
    if (!ann) return null;
    this.db.query(`DELETE FROM annotations WHERE id = ?`).run(annotationId);
    return { artifactId: ann.artifact_id };
  }

  // -------------------- Feedback Queue & Formatting --------------------

  createFeedbackDispatch(
    idOrSlug: string,
    input: CreateFeedbackDispatchInput,
    studioUrl: string,
    liveFilesOverride?: Record<string, string>
  ): FeedbackDispatch | null {
    const artifact = this.getArtifact(idOrSlug);
    if (!artifact) return null;

    const allAnnotations = this.listAnnotations(artifact.id, "open");
    const selected = input.annotationIds?.length
      ? allAnnotations.filter((a) => input.annotationIds!.includes(a.id))
      : allAnnotations;

    const diffResult = input.includeDiff
      ? this.getDiff(artifact.id, undefined, undefined, liveFilesOverride)
      : null;

    const payloadMarkdown = formatFeedbackPrompt({
      artifactId: artifact.id,
      slug: artifact.slug,
      title: artifact.title,
      version: artifact.latestVersion,
      studioUrl,
      summary: input.summary,
      annotations: selected,
      diff: diffResult?.diff ?? null,
    });

    const id = uid("fb");
    const ts = nowIso();
    const threadId = input.threadId ?? artifact.threadId;
    const annotationIds = selected.map((a) => a.id);

    this.db
      .query(
        `INSERT INTO feedback_dispatches (id, artifact_id, revision_id, thread_id, summary, payload_markdown, annotation_ids_json, status, created_at, delivered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`
      )
      .run(
        id,
        artifact.id,
        artifact.latestRevisionId,
        threadId,
        input.summary ?? null,
        payloadMarkdown,
        JSON.stringify(annotationIds),
        ts
      );

    return {
      id,
      artifactId: artifact.id,
      revisionId: artifact.latestRevisionId,
      threadId,
      summary: input.summary ?? null,
      payloadMarkdown,
      annotationIds,
      status: "pending",
      createdAt: ts,
      deliveredAt: null,
    };
  }

  markDispatchStatus(id: string, status: "delivered" | "acknowledged"): void {
    this.db
      .query(
        `UPDATE feedback_dispatches SET status = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ?`
      )
      .run(status, nowIso(), id);
  }

  listFeedbackDispatches(idOrSlug: string): FeedbackDispatch[] {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return [];
    const rows = this.db
      .query<FeedbackRow, [string]>(
        `SELECT * FROM feedback_dispatches WHERE artifact_id = ? ORDER BY created_at DESC LIMIT 30`
      )
      .all(row.id);
    return rows.map((r) => ({
      id: r.id,
      artifactId: r.artifact_id,
      revisionId: r.revision_id,
      threadId: r.thread_id,
      summary: r.summary,
      payloadMarkdown: r.payload_markdown,
      annotationIds: JSON.parse(r.annotation_ids_json) as string[],
      status: r.status,
      createdAt: r.created_at,
      deliveredAt: r.delivered_at,
    }));
  }

  // -------------------- Binary Assets --------------------

  uploadAsset(
    idOrSlug: string,
    filename: string,
    mimeType: string | undefined,
    bytes: Uint8Array
  ): AssetItem | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;

    if (bytes.byteLength > this.maxAssetBytes) {
      throw new Error(
        `Asset exceeds maximum allowed size (${Math.round(this.maxAssetBytes / (1024 * 1024))}MB)`
      );
    }

    const cleanName = normalizeFilePath(filename).replace(/\//g, "_");
    const safeMime = inferMimeFromFilename(cleanName, mimeType);
    if (!ALLOWED_ASSET_MIME_PREFIXES.some((prefix) => safeMime.startsWith(prefix))) {
      throw new Error(`Unsupported asset MIME type: "${safeMime}"`);
    }

    const hash = storeBlob(this.blobsDir, bytes);

    const existing = this.db
      .query<AssetRow, [string, string]>(
        `SELECT * FROM assets WHERE artifact_id = ? AND filename = ?`
      )
      .get(row.id, cleanName);

    const ts = nowIso();
    // Always generate a fresh access token on overwrite so immutable caches invalidate cleanly
    const newAccessToken = randomBytes(16).toString("hex");
    if (existing) {
      this.db
        .query(
          `UPDATE assets SET mime_type = ?, byte_size = ?, sha256 = ?, access_token = ?, created_at = ? WHERE id = ?`
        )
        .run(safeMime, bytes.byteLength, hash, newAccessToken, ts, existing.id);
      return this.mapAsset({
        ...existing,
        mime_type: safeMime,
        byte_size: bytes.byteLength,
        sha256: hash,
        access_token: newAccessToken,
        created_at: ts,
      });
    }

    const id = uid("ast");
    this.db
      .query(
        `INSERT INTO assets (id, artifact_id, filename, mime_type, byte_size, sha256, access_token, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, row.id, cleanName, safeMime, bytes.byteLength, hash, newAccessToken, ts);

    return this.mapAsset({
      id,
      artifact_id: row.id,
      filename: cleanName,
      mime_type: safeMime,
      byte_size: bytes.byteLength,
      sha256: hash,
      access_token: newAccessToken,
      created_at: ts,
    });
  }

  listAssets(artifactId: string): AssetItem[] {
    const rows = this.db
      .query<AssetRow, [string]>(
        `SELECT * FROM assets WHERE artifact_id = ? ORDER BY created_at DESC`
      )
      .all(artifactId);
    return rows.map((r) => this.mapAsset(r));
  }

  getAssetBytesList(
    artifactId: string
  ): Array<{ filename: string; mimeType: string; bytes: Uint8Array }> {
    const rows = this.db
      .query<AssetRow, [string]>(`SELECT * FROM assets WHERE artifact_id = ?`)
      .all(artifactId);
    const out: Array<{ filename: string; mimeType: string; bytes: Uint8Array }> = [];
    for (const row of rows) {
      const blobPath = join(this.blobsDir, row.sha256);
      if (existsSync(blobPath)) {
        out.push({ filename: row.filename, mimeType: row.mime_type, bytes: new Uint8Array(readFileSync(blobPath)) });
      }
    }
    return out;
  }

  getAssetPayloadByToken(
    accessToken: string,
    expectedFilename?: string
  ): { asset: AssetRow; visibility: Visibility; bytes: Uint8Array } | null {
    const row = this.db
      .query<AssetRow & { visibility: Visibility }, [string]>(
        `SELECT a.*, art.visibility FROM assets a JOIN artifacts art ON art.id = a.artifact_id
         WHERE a.access_token = ? AND art.deleted_at IS NULL LIMIT 1`
      )
      .get(accessToken);
    if (!row) return null;
    if (expectedFilename && row.filename !== expectedFilename) return null;
    const blobPath = join(this.blobsDir, row.sha256);
    if (!existsSync(blobPath)) return null;
    return {
      asset: row,
      visibility: row.visibility,
      bytes: new Uint8Array(readFileSync(blobPath)),
    };
  }

  deleteAsset(assetId: string): { artifactId: string } | null {
    const row = this.db
      .query<{ artifact_id: string }, [string]>(`SELECT artifact_id FROM assets WHERE id = ?`)
      .get(assetId);
    if (!row) return null;
    this.db.query(`DELETE FROM assets WHERE id = ?`).run(assetId);
    return { artifactId: row.artifact_id };
  }

  // -------------------- Artifact-Scoped KV Storage --------------------

  listKv(idOrSlug: string): KvEntry[] {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return [];
    const rows = this.db
      .query<{ key: string; value_json: string; updated_at: string }, [string]>(
        `SELECT key, value_json, updated_at FROM artifact_kv WHERE artifact_id = ? ORDER BY key ASC`
      )
      .all(row.id);
    return rows.map((r) => ({
      key: r.key,
      value: JSON.parse(r.value_json),
      updatedAt: r.updated_at,
    }));
  }

  getKv(idOrSlug: string, key: string): { found: boolean; value: unknown } {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return { found: false, value: undefined };
    const entry = this.db
      .query<{ value_json: string }, [string, string]>(
        `SELECT value_json FROM artifact_kv WHERE artifact_id = ? AND key = ?`
      )
      .get(row.id, key);
    return entry ? { found: true, value: JSON.parse(entry.value_json) } : { found: false, value: undefined };
  }

  setKv(idOrSlug: string, key: string, value: unknown): KvEntry | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;
    const serialized = JSON.stringify(value ?? null);
    if (Buffer.byteLength(serialized, "utf8") > 512 * 1024) {
      throw new Error("KV value exceeds 512KB limit");
    }
    const ts = nowIso();
    this.db
      .query(
        `INSERT INTO artifact_kv (artifact_id, key, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(artifact_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(row.id, key, serialized, ts);
    return { key, value, updatedAt: ts };
  }

  deleteKv(idOrSlug: string, key: string): boolean {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return false;
    const res = this.db
      .query(`DELETE FROM artifact_kv WHERE artifact_id = ? AND key = ?`)
      .run(row.id, key);
    return res.changes > 0;
  }
}
