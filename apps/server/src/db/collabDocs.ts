import type { Database } from "bun:sqlite";

const MAX_AGE_DAYS = 30;

export interface CollabDoc {
  epoch: string;
  state: Uint8Array;
}

/**
 * The live editing document of each artifact, kept next to its versions. It only serves open tabs: the text itself is in
 * the versions, so a document that is missing or out of date can always be made again from the latest one.
 */
export class CollabDocStore {
  constructor(private readonly db: Database) {}

  cleanUp(): void {
    const cutoff = new Date(Date.now() - MAX_AGE_DAYS * 86_400_000).toISOString();
    this.db.query(`DELETE FROM collab_docs WHERE updated_at < ?`).run(cutoff);
  }

  read(artifactId: string): CollabDoc | null {
    return this.db
      .query<CollabDoc, [string]>(`SELECT epoch, state FROM collab_docs WHERE artifact_id = ?`)
      .get(artifactId);
  }

  save(artifactId: string, { epoch, state }: CollabDoc): void {
    this.db
      .query(`INSERT OR REPLACE INTO collab_docs (artifact_id, epoch, state, updated_at) VALUES (?, ?, ?, ?)`)
      .run(artifactId, epoch, state, new Date().toISOString());
  }

  remove(artifactId: string): void {
    this.db.query(`DELETE FROM collab_docs WHERE artifact_id = ?`).run(artifactId);
  }
}
