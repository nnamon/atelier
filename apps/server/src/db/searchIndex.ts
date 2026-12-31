import type { Database } from "bun:sqlite";
import { storageProblem } from "./errors.js";
import { indexedText, plainText } from "./search.js";

/** Goes up whenever the index stores something new about every artifact. */
const INDEX_VERSION = 1;
/** Indexing a longer text takes long enough to be noticed, so it is done once nobody is saving. */
const MAX_DIRECT_CHARS = 100_000;
const SETTLE_MS = 5_000;
const RETRY_MS = 60_000;

interface Searchable {
  id: string;
  title: string;
  slug: string;
  tags: string[];
  entryFile: string;
  files: Record<string, string>;
}

/** Keeps the full-text index up to date. */
export class SearchIndex {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private isStopped = false;

  constructor(
    private readonly db: Database,
    private readonly read: (artifactId: string) => Searchable | null
  ) {}

  /** Picks up what was left to do, which is everything after an upgrade that changed the index. */
  start(): void {
    const { user_version: version } = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
    if (version < INDEX_VERSION) {
      this.db.transaction(() => {
        this.db.exec("INSERT OR IGNORE INTO index_queue SELECT id FROM artifacts");
        this.db.exec(`PRAGMA user_version = ${INDEX_VERSION}`);
      })();
    }
    this.wake();
  }

  stop(): void {
    this.isStopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** To be called with every change. A long text can be searched a few seconds later. */
  update(artifact: Searchable): void {
    const chars = Object.values(artifact.files).reduce((sum, text) => sum + text.length, 0);
    if (chars <= MAX_DIRECT_CHARS) return this.write(artifact);
    this.db.query(`INSERT OR IGNORE INTO index_queue (artifact_id) VALUES (?)`).run(artifact.id);
    this.wake();
  }

  remove(artifactId: string): void {
    this.db.query(`DELETE FROM artifact_fts WHERE artifact_id = ?`).run(artifactId);
    this.db.query(`DELETE FROM index_queue WHERE artifact_id = ?`).run(artifactId);
  }

  private write({ id, title, slug, tags, entryFile, files }: Searchable): void {
    const body = indexedText(files, entryFile);
    this.db.transaction(() => {
      this.remove(id);
      this.db
        .query(`INSERT INTO artifact_fts (artifact_id, title, slug, tags, body) VALUES (?, ?, ?, ?, ?)`)
        .run(id, plainText(title), slug, tags.join(" "), body);
    })();
  }

  /** Indexes one waiting artifact, and then the next, with enough time in between for everything else. */
  private wake(delay = SETTLE_MS): void {
    if (this.timer || this.isStopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const next = this.db.query<{ artifact_id: string }, []>(`SELECT artifact_id FROM index_queue LIMIT 1`).get();
      if (!next) return;
      const started = performance.now();
      try {
        const artifact = this.read(next.artifact_id);
        if (artifact) this.write(artifact);
        else this.remove(next.artifact_id);
      } catch (err) {
        console.error("[atelier] could not index", next.artifact_id, err);
        if (storageProblem(err)) return this.wake(RETRY_MS);
        this.db.query(`DELETE FROM index_queue WHERE artifact_id = ?`).run(next.artifact_id);
      }
      this.wake(5 * (performance.now() - started));
    }, delay);
    this.timer.unref?.();
  }
}
