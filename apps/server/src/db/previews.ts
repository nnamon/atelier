import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { storeBlob } from "./blobs.js";

export type Theme = "light" | "dark";

/** Which windows should take a new picture of an artifact they show. */
export type PreviewWanted = "any" | "wide" | null;

interface PreviewRow {
  artifact_id: string;
  theme: Theme;
  version: number;
  viewport_width: number;
  mime_type: string;
  sha256: string;
  /** Taken when the page may still have been loading: shown, until there is a better one. */
  is_draft: number;
  created_at: string;
}

/** In a narrower window a page shows its phone layout, which makes a poor library card. */
const WIDE_PX = 720;

/** One picture per artifact and theme, taken in the browser of whoever opens it, for the cards in the library. */
export class PreviewStore {
  constructor(
    private readonly db: Database,
    private readonly blobsDir: string
  ) {}

  private row(artifactId: string, theme: Theme): PreviewRow | null {
    return this.db
      .query<PreviewRow, [string, string]>(`SELECT * FROM previews WHERE artifact_id = ? AND theme = ?`)
      .get(artifactId, theme);
  }

  /** The picture to show in a theme: the newest version first, then the one taken in that theme. */
  read(artifactId: string, theme: Theme): { mimeType: string; sha256: string; bytes: Uint8Array } | null {
    const row = this.db
      .query<PreviewRow, [string, string]>(
        `SELECT * FROM previews WHERE artifact_id = ? ORDER BY version DESC, theme = ? DESC LIMIT 1`
      )
      .get(artifactId, theme);
    const path = row && join(this.blobsDir, row.sha256);
    if (!path || !existsSync(path)) return null;
    return { mimeType: row.mime_type, sha256: row.sha256, bytes: new Uint8Array(readFileSync(path)) };
  }

  /** `changedAt`: when anything the page loads, other than its own source, last changed. */
  wanted(artifactId: string, theme: Theme, latestVersion: number, changedAt: string): PreviewWanted {
    const row = this.row(artifactId, theme);
    if (!row || !existsSync(join(this.blobsDir, row.sha256))) return "any";
    const isWide = row.viewport_width >= WIDE_PX;
    const isCurrent = row.version >= latestVersion && row.created_at >= changedAt && !row.is_draft;
    if (isCurrent) return isWide ? null : "wide";
    return isWide ? "wide" : "any";
  }

  /** Returns false when the picture it would replace is the better one. */
  save(
    artifactId: string,
    preview: {
      theme: Theme;
      version: number;
      viewportWidth: number;
      isDraft?: boolean;
      mimeType: string;
      bytes: Uint8Array;
    }
  ): boolean {
    const old = this.row(artifactId, preview.theme);
    if (old) {
      const isNarrower = old.viewport_width >= WIDE_PX && preview.viewportWidth < WIDE_PX;
      const isLessSure = old.version === preview.version && !old.is_draft && preview.isDraft;
      if (old.version > preview.version || isNarrower || isLessSure) return false;
    }
    const sha256 = storeBlob(this.blobsDir, preview.bytes);
    this.db
      .query(
        `INSERT OR REPLACE INTO previews
           (artifact_id, theme, version, viewport_width, mime_type, byte_size, sha256, is_draft, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        artifactId,
        preview.theme,
        preview.version,
        preview.viewportWidth,
        preview.mimeType,
        preview.bytes.byteLength,
        sha256,
        preview.isDraft ? 1 : 0,
        new Date().toISOString()
      );
    if (old && old.sha256 !== sha256) this.dropFileIfUnused(old.sha256);
    return true;
  }

  /** Gives a duplicate the pictures of the version it was made from. */
  copy(fromId: string, fromVersion: number, toId: string, toVersion: number): void {
    this.db
      .query(
        `INSERT INTO previews
           (artifact_id, theme, version, viewport_width, mime_type, byte_size, sha256, is_draft, created_at)
         SELECT ?, theme, ?, viewport_width, mime_type, byte_size, sha256, is_draft, ? FROM previews
         WHERE artifact_id = ? AND version = ?`
      )
      .run(toId, toVersion, new Date().toISOString(), fromId, fromVersion);
  }

  remove(artifactId: string): void {
    const rows = this.db.query<PreviewRow, [string]>(`SELECT * FROM previews WHERE artifact_id = ?`).all(artifactId);
    this.db.query(`DELETE FROM previews WHERE artifact_id = ?`).run(artifactId);
    for (const { sha256 } of rows) this.dropFileIfUnused(sha256);
  }

  /** The same bytes may also be an asset, a shared file, or the picture of a duplicate. */
  private dropFileIfUnused(sha256: string): void {
    const isUsed = this.db
      .query(
        `SELECT 1 FROM previews WHERE sha256 = ?1 UNION ALL SELECT 1 FROM assets WHERE sha256 = ?1
         UNION ALL SELECT 1 FROM project_files WHERE sha256 = ?1 LIMIT 1`
      )
      .get(sha256);
    if (!isUsed) rmSync(join(this.blobsDir, sha256), { force: true });
  }
}
