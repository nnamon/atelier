import { Database } from "bun:sqlite";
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
`;

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  return db;
}
