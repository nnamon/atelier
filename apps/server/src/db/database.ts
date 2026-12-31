import { constants, Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  entry_file TEXT NOT NULL,
  project TEXT,
  thread_id TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'private',
  share_token TEXT NOT NULL,
  latest_revision_id TEXT,
  latest_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project);
CREATE INDEX IF NOT EXISTS idx_artifacts_thread ON artifacts(thread_id);
CREATE INDEX IF NOT EXISTS idx_artifacts_updated ON artifacts(updated_at DESC);

CREATE TABLE IF NOT EXISTS blobs (
  hash TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  parent_revision_id TEXT,
  author_type TEXT NOT NULL,
  author_label TEXT NOT NULL,
  message TEXT,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(artifact_id, version)
);

CREATE INDEX IF NOT EXISTS idx_revisions_artifact ON revisions(artifact_id, version DESC);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  access_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  UNIQUE(artifact_id, filename)
);

CREATE INDEX IF NOT EXISTS idx_assets_artifact ON assets(artifact_id);

CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  revision_id TEXT,
  author_type TEXT NOT NULL,
  author_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  anchor_type TEXT NOT NULL DEFAULT 'general',
  anchor_json TEXT NOT NULL DEFAULT '{}',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_annotations_artifact ON annotations(artifact_id, created_at ASC);

CREATE TABLE IF NOT EXISTS annotation_replies (
  id TEXT PRIMARY KEY,
  annotation_id TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL,
  author_label TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_annotation_replies_parent ON annotation_replies(annotation_id, created_at ASC);

CREATE TABLE IF NOT EXISTS feedback_dispatches (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  revision_id TEXT,
  thread_id TEXT,
  summary TEXT,
  payload_markdown TEXT NOT NULL,
  annotation_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_feedback_artifact ON feedback_dispatches(artifact_id, created_at DESC);

CREATE TABLE IF NOT EXISTS artifact_kv (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (artifact_id, key)
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_files (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  is_text INTEGER NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  access_token TEXT NOT NULL UNIQUE,
  author_label TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, path)
);

-- Uploads that nothing refers to any more, and when that was noticed.
CREATE TABLE IF NOT EXISTS unused_files (
  name TEXT PRIMARY KEY,
  since INTEGER NOT NULL
) WITHOUT ROWID;

-- The picture on a library card: per theme, the newest version somebody opened in a browser.
CREATE TABLE IF NOT EXISTS previews (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  theme TEXT NOT NULL,
  version INTEGER NOT NULL,
  viewport_width INTEGER NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (artifact_id, theme)
);

-- Old slugs keep resolving inside the studio after a rename (never on public /s/ links).
CREATE TABLE IF NOT EXISTS slug_aliases (
  slug TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS artifact_links (
  from_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  to_slug TEXT NOT NULL,
  PRIMARY KEY (from_id, to_slug)
);
CREATE INDEX IF NOT EXISTS idx_artifact_links_to ON artifact_links(to_slug);

-- Durable event log: watcher cursors survive restarts, and it feeds the activity view.
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  author_type TEXT NOT NULL,
  author_label TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_artifact ON events(artifact_id, seq);

-- The live editing document of each artifact. A tab that was open before a restart recognises it by its epoch.
CREATE TABLE IF NOT EXISTS collab_docs (
  artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE,
  epoch TEXT NOT NULL,
  state BLOB NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS artifact_fts USING fts5(
  artifact_id UNINDEXED, title, slug, tags, body, tokenize = 'trigram'
);
-- What the full-text index is behind with.
CREATE TABLE IF NOT EXISTS index_queue (
  artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE
);
`;

/** Columns added after v0.0.16. `CREATE TABLE IF NOT EXISTS` never alters existing tables. */
const ADDED_COLUMNS: Array<[table: string, column: string, ddl: string]> = [
  ["artifacts", "starred", "INTEGER NOT NULL DEFAULT 0"],
  ["artifacts", "deleted_at", "TEXT"],
  ["artifacts", "share_history", "INTEGER NOT NULL DEFAULT 0"],
  ["previews", "is_draft", "INTEGER NOT NULL DEFAULT 0"],
];

function migrateColumns(db: Database): void {
  for (const [table, column, ddl] of ADDED_COLUMNS) {
    const cols = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }
}

/**
 * Until the result is called, everything written is added to the log. The backup copies the database file and then the log,
 * and would have to begin again if the log did.
 */
export function keepLog(db: Database): () => void {
  db.exec("PRAGMA wal_autocheckpoint = 0;");
  return () => db.exec("PRAGMA wal_autocheckpoint = 1000;");
}

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath, { create: true });
  // The files next to the database stay when Atelier stops. Without them it could not start again on a full disk.
  if (dbPath !== ":memory:") db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1);
  db.exec("PRAGMA journal_mode = WAL;");
  // One huge save should not leave its size behind.
  db.exec("PRAGMA journal_size_limit = 16777216;");
  db.exec("PRAGMA foreign_keys = ON;");
  // FULL: an edit reported as saved survives a power cut, not only a process crash.
  db.exec("PRAGMA synchronous = FULL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  migrateColumns(db);
  return db;
}
