import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  DEFAULT_ENTRY_FILE,
  SlugSchema,
  computeTreeDiff,
  formatFeedbackPrompt,
  normalizeFilePath,
  type AnnotationAnchor,
  type AnnotationReply,
  type AnnotationThread,
  type ArtifactDetail,
  type ArtifactKind,
  type ArtifactSummary,
  type AssetItem,
  type AuthorType,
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
  "text/csv",
  "text/plain",
  "application/json",
  "application/octet-stream",
  "application/pdf",
  "application/wasm",
];

const MIME_BY_EXT: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".obj": "text/plain",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

export function inferMimeFromFilename(filename: string, provided?: string): string {
  const clean = provided?.toLowerCase().split(";")[0]?.trim();
  if (clean && clean !== "application/octet-stream") return clean;
  const ext = extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? clean ?? "application/octet-stream";
}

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

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function nowIso(): string {
  return new Date().toISOString();
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class PatchConflictError extends Error {
  constructor(
    message: string,
    public readonly filePath: string,
    public readonly currentContent: string,
    public readonly targetText?: string
  ) {
    super(message);
    this.name = "PatchConflictError";
  }
}

export class AtelierRepository {
  constructor(
    private readonly db: Database,
    private readonly blobsDir: string,
    private readonly maxAssetBytes: number
  ) {
    mkdirSync(this.blobsDir, { recursive: true });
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
      out[path] = byHash.get(hash) ?? "";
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
      manifest[cleanPath] = this.putTextBlob(content);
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

  private countOpenAnnotations(artifactId: string): number {
    const row = this.db
      .query<{ count: number }, [string]>(
        `SELECT COUNT(*) as count FROM annotations WHERE artifact_id = ? AND status = 'open'`
      )
      .get(artifactId);
    return row?.count ?? 0;
  }

  private mapSummary(row: ArtifactRow): ArtifactSummary {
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
      openAnnotationCount: this.countOpenAnnotations(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  findArtifactRow(idOrSlug: string): ArtifactRow | null {
    return (
      this.db
        .query<ArtifactRow, [string, string]>(
          `SELECT * FROM artifacts WHERE id = ? OR slug = ? LIMIT 1`
        )
        .get(idOrSlug, idOrSlug) ?? null
    );
  }

  createArtifact(input: CreateArtifactInput): ArtifactDetail {
    const id = uid("art");
    const slug = input.slug ? SlugSchema.parse(input.slug).toLowerCase() : slugify(input.title);
    const kind = input.kind;
    const defaultEntry = DEFAULT_ENTRY_FILE[kind];

    let files: Record<string, string> = {};
    if (input.files && Object.keys(input.files).length > 0) {
      for (const [k, v] of Object.entries(input.files)) {
        files[normalizeFilePath(k)] = v;
      }
    } else if (input.content !== undefined) {
      const entry = input.entryFile ? normalizeFilePath(input.entryFile) : defaultEntry;
      files = { [entry]: input.content };
    } else {
      throw new Error("Either `files` or `content` must be provided");
    }

    const entryFile = input.entryFile
      ? normalizeFilePath(input.entryFile)
      : files[defaultEntry] !== undefined
        ? defaultEntry
        : Object.keys(files)[0]!;

    const ts = nowIso();
    const shareToken = randomBytes(12).toString("hex");

    const tx = this.db.transaction(() => {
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
            input.project ?? null,
            input.threadId ?? null,
            JSON.stringify(input.tags ?? []),
            input.visibility,
            shareToken,
            ts,
            ts
          );
      } catch (err) {
        if (err instanceof Error && err.message.includes("UNIQUE constraint failed: artifacts.slug")) {
          throw new ConflictError(`Slug "${slug}" is already in use.`);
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
      ...this.mapSummary(row),
      latestRevisionId: row.latest_revision_id ?? targetRev.id,
      latestVersion: row.latest_version,
      viewingVersion: targetRev.version,
      files,
      revisions: revRows.map((r) => this.mapRevision(r)),
      assets,
    };
  }

  listArtifacts(filter?: {
    project?: string;
    threadId?: string;
    kind?: ArtifactKind;
    query?: string;
    visibility?: Visibility;
    limit?: number;
  }): ArtifactSummary[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (filter?.project) {
      clauses.push("project = ?");
      params.push(filter.project);
    }
    if (filter?.threadId) {
      clauses.push("thread_id = ?");
      params.push(filter.threadId);
    }
    if (filter?.kind) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter?.visibility) {
      clauses.push("visibility = ?");
      params.push(filter.visibility);
    }
    if (filter?.query?.trim()) {
      const q = `%${filter.query.trim().toLowerCase()}%`;
      clauses.push("(LOWER(title) LIKE ? OR LOWER(slug) LIKE ? OR LOWER(tags_json) LIKE ?)");
      params.push(q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter?.limit ?? 100, 1), 250);
    params.push(limit);

    const rows = this.db
      .query<ArtifactRow, (string | number)[]>(
        `SELECT * FROM artifacts ${where} ORDER BY updated_at DESC LIMIT ?`
      )
      .all(...params);

    return rows.map((r) => this.mapSummary(r));
  }

  updateArtifact(
    idOrSlug: string,
    input: UpdateArtifactInput
  ): { artifact: ArtifactDetail; createdRevision: boolean } | null {
    const existing = this.getArtifact(idOrSlug);
    if (!existing) return null;

    let createdRevision = false;
    const tx = this.db.transaction(() => {
      const ts = nowIso();
      const nextTitle = input.title ?? existing.title;
      const nextKind = input.kind ?? existing.kind;
      const nextProject = input.project === undefined ? existing.project : input.project;
      const nextThread = input.threadId === undefined ? existing.threadId : input.threadId;
      const nextTags = input.tags ?? existing.tags;

      const hasFileChanges = Boolean(
        input.files ||
          input.content !== undefined ||
          input.deleteFiles?.length ||
          input.replaceAll
      );
      const nextFiles = input.replaceAll ? {} : { ...existing.files };

      if (input.content !== undefined && !input.files) {
        const target = input.entryFile ? normalizeFilePath(input.entryFile) : existing.entryFile;
        nextFiles[target] = input.content;
      }
      if (input.files) {
        for (const [rawPath, content] of Object.entries(input.files)) {
          nextFiles[normalizeFilePath(rawPath)] = content;
        }
      }
      if (input.deleteFiles) {
        for (const rawPath of input.deleteFiles) {
          delete nextFiles[normalizeFilePath(rawPath)];
        }
      }

      if (hasFileChanges && Object.keys(nextFiles).length === 0) {
        throw new Error("Artifact must retain at least one file");
      }

      const nextEntry = input.entryFile
        ? normalizeFilePath(input.entryFile)
        : nextFiles[existing.entryFile] !== undefined
          ? existing.entryFile
          : Object.keys(nextFiles)[0] ?? existing.entryFile;

      this.db
        .query(
          `UPDATE artifacts SET title = ?, kind = ?, entry_file = ?, project = ?, thread_id = ?, tags_json = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          nextTitle,
          nextKind,
          nextEntry,
          nextProject,
          nextThread,
          JSON.stringify(nextTags),
          ts,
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

    const updated = this.getArtifact(existing.id);
    return updated ? { artifact: updated, createdRevision } : null;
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
      for (const edit of input.edits) {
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
    return artifactId ? this.getArtifact(artifactId) : null;
  }

  setShare(idOrSlug: string, input: SetShareInput): ArtifactDetail | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;
    const nextSlug = input.slug ? SlugSchema.parse(input.slug).toLowerCase() : row.slug;

    const tx = this.db.transaction(() => {
      try {
        this.db
          .query(`UPDATE artifacts SET visibility = ?, slug = ?, updated_at = ? WHERE id = ?`)
          .run(input.visibility, nextSlug, nowIso(), row.id);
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
      }
    });
    tx();

    return this.getArtifact(row.id);
  }

  deleteArtifact(idOrSlug: string): { id: string } | null {
    const row = this.findArtifactRow(idOrSlug);
    if (!row) return null;
    this.db.query(`DELETE FROM artifacts WHERE id = ?`).run(row.id);
    return { id: row.id };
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

    const hash = sha256Bytes(bytes);
    const blobPath = join(this.blobsDir, hash);
    if (!existsSync(blobPath)) {
      writeFileSync(blobPath, bytes);
    }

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

  getAssetBytesList(artifactId: string): Array<{ filename: string; bytes: Uint8Array }> {
    const rows = this.db
      .query<AssetRow, [string]>(`SELECT * FROM assets WHERE artifact_id = ?`)
      .all(artifactId);
    const out: Array<{ filename: string; bytes: Uint8Array }> = [];
    for (const row of rows) {
      const blobPath = join(this.blobsDir, row.sha256);
      if (existsSync(blobPath)) {
        out.push({ filename: row.filename, bytes: new Uint8Array(readFileSync(blobPath)) });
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
        `SELECT a.*, art.visibility FROM assets a JOIN artifacts art ON art.id = a.artifact_id WHERE a.access_token = ? LIMIT 1`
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
