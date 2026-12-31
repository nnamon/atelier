import type { Database } from "bun:sqlite";
import type { AuthorType } from "@atelier/shared";

export type ArtifactEventType =
  | "annotation_created"
  | "annotation_replied"
  | "annotation_resolved"
  | "feedback_dispatched"
  | "revision_created"
  | "artifact_created";

export const ALL_EVENT_TYPES: ReadonlySet<ArtifactEventType> = new Set([
  "annotation_created",
  "annotation_replied",
  "annotation_resolved",
  "feedback_dispatched",
  "revision_created",
  "artifact_created",
]);

export const DEFAULT_WATCH_EVENTS: ReadonlySet<ArtifactEventType> = new Set([
  "annotation_created",
  "annotation_replied",
  "feedback_dispatched",
]);

export interface ArtifactEventRecord {
  seq: number;
  artifactId: string;
  type: ArtifactEventType;
  authorType: AuthorType;
  authorLabel: string;
  createdAt: string;
  payload?: Record<string, unknown>;
}

export interface WatcherInfo {
  count: number;
  agents: string[];
}

interface Subscriber {
  id: string;
  artifactId: string;
  agentLabel: string;
  types: ReadonlySet<ArtifactEventType>;
  includeAgent: boolean;
  onEvent: (event: ArtifactEventRecord) => void;
  /** Nothing more will come. */
  onEnd: () => void;
}

const EVENT_RETENTION_DAYS = 90;

interface EventRow {
  seq: number;
  artifact_id: string;
  type: ArtifactEventType;
  author_type: AuthorType;
  author_label: string;
  payload_json: string | null;
  created_at: string;
}

function mapEvent(row: EventRow): ArtifactEventRecord {
  return {
    seq: row.seq,
    artifactId: row.artifact_id,
    type: row.type,
    authorType: row.author_type,
    authorLabel: row.author_label,
    createdAt: row.created_at,
    payload: row.payload_json ? (JSON.parse(row.payload_json) as Record<string, unknown>) : undefined,
  };
}

export function parseEventFilter(raw: string | undefined): ReadonlySet<ArtifactEventType> {
  if (!raw || raw.trim() === "" || raw.trim() === "default") {
    return DEFAULT_WATCH_EVENTS;
  }
  if (raw.trim() === "all" || raw.trim() === "*") {
    return ALL_EVENT_TYPES;
  }
  const picked = new Set<ArtifactEventType>();
  for (const part of raw.split(",")) {
    const clean = part.trim() as ArtifactEventType;
    if (ALL_EVENT_TYPES.has(clean)) picked.add(clean);
  }
  return picked.size > 0 ? picked : DEFAULT_WATCH_EVENTS;
}

/**
 * Persists every artifact event and wakes subscribed watchers. Sequence numbers live in SQLite, so
 * an agent that re-arms with `after=<cursor>` across a server restart still gets what it missed.
 */
export class ArtifactEventBus {
  private subCounter = 0;
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly workspaceListeners = new Set<() => void>();

  constructor(private readonly db: Database) {}

  cleanUp(): void {
    const cutoff = new Date(Date.now() - EVENT_RETENTION_DAYS * 86_400_000).toISOString();
    this.db.query(`DELETE FROM events WHERE created_at < ?`).run(cutoff);
  }

  /** Highest sequence number ever issued (stable even after old rows are pruned). */
  private maxSeq(): number {
    return (
      this.db
        .query<{ seq: number }, []>(`SELECT seq FROM sqlite_sequence WHERE name = 'events'`)
        .get()?.seq ?? 0
    );
  }

  getCursor(artifactId: string): number {
    const last = this.db
      .query<{ seq: number | null }, [string]>(`SELECT MAX(seq) AS seq FROM events WHERE artifact_id = ?`)
      .get(artifactId)?.seq;
    return last ?? this.maxSeq();
  }

  /** Where a watcher goes on: after the event that it says it saw last, or else from now on. */
  positionOf(artifactId: string, after: string | undefined): number {
    if (after === undefined || !/^\d+$/.test(after)) return this.getCursor(artifactId);
    // A cursor from another database can be higher than any here. That watcher would never hear anything again.
    return Math.min(Number(after), this.maxSeq());
  }

  getSince(
    artifactId: string,
    after: number,
    types: ReadonlySet<ArtifactEventType>,
    includeAgent: boolean
  ): ArtifactEventRecord[] {
    return this.db
      .query<EventRow, [string, number]>(
        `SELECT * FROM events WHERE artifact_id = ? AND seq > ? ORDER BY seq`
      )
      .all(artifactId, after)
      .map(mapEvent)
      .filter((ev) => types.has(ev.type) && (includeAgent || ev.authorType !== "agent"));
  }

  /** Workspace views refetch on this ping; it carries no data and is never persisted. */
  onWorkspaceChange(listener: () => void): () => void {
    this.workspaceListeners.add(listener);
    return () => this.workspaceListeners.delete(listener);
  }

  pingWorkspace(): void {
    for (const listener of Array.from(this.workspaceListeners)) {
      try {
        listener();
      } catch {
        // isolate listener failures
      }
    }
  }

  publish(
    artifactId: string,
    input: {
      type: ArtifactEventType;
      authorType: AuthorType;
      authorLabel: string;
      payload?: Record<string, unknown>;
    }
  ): { event: ArtifactEventRecord; notifiedWatchers: number } {
    const createdAt = new Date().toISOString();
    const { seq } = this.db
      .query<{ seq: number }, [string, string, string, string, string | null, string]>(
        `INSERT INTO events (artifact_id, type, author_type, author_label, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING seq`
      )
      .get(
        artifactId,
        input.type,
        input.authorType,
        input.authorLabel,
        input.payload ? JSON.stringify(input.payload) : null,
        createdAt
      )!;
    const event: ArtifactEventRecord = { seq, artifactId, createdAt, ...input };
    this.pingWorkspace();

    let notifiedWatchers = 0;
    const subs = this.subscribers.get(artifactId);
    if (subs && subs.size > 0) {
      // Snapshot so one-shot /wait listeners can safely unsubscribe inside onEvent
      for (const sub of Array.from(subs)) {
        if (!sub.types.has(event.type)) continue;
        if (!sub.includeAgent && event.authorType === "agent") continue;
        notifiedWatchers++;
        try {
          sub.onEvent(event);
        } catch {
          // isolate subscriber failures
        }
      }
    }

    return { event, notifiedWatchers };
  }

  subscribe(
    artifactId: string,
    opts: {
      agentLabel: string;
      types: ReadonlySet<ArtifactEventType>;
      includeAgent: boolean;
      onEvent: (event: ArtifactEventRecord) => void;
      onEnd: () => void;
    }
  ): { watcherId: string; unsubscribe: () => void } {
    const watcherId = `watch_${++this.subCounter}`;
    const sub: Subscriber = { id: watcherId, artifactId, ...opts };
    let subs = this.subscribers.get(artifactId);
    if (!subs) {
      subs = new Set();
      this.subscribers.set(artifactId, subs);
    }
    subs.add(sub);

    const unsubscribe = () => {
      const set = this.subscribers.get(artifactId);
      if (!set) return;
      set.delete(sub);
      if (set.size === 0) this.subscribers.delete(artifactId);
    };

    return { watcherId, unsubscribe };
  }

  getWatchers(artifactId: string): WatcherInfo {
    const subs = this.subscribers.get(artifactId);
    if (!subs || subs.size === 0) return { count: 0, agents: [] };
    const unique = new Set<string>();
    for (const s of subs) unique.add(s.agentLabel);
    return { count: subs.size, agents: Array.from(unique) };
  }

  /** Tells everybody who watches an artifact that it is gone. */
  clearArtifact(artifactId: string): void {
    const subs = this.subscribers.get(artifactId);
    this.subscribers.delete(artifactId);
    for (const sub of subs ?? []) sub.onEnd();
  }

  /** Before the server stops: who waits gets an answer and can ask again, instead of a broken connection. */
  close(): void {
    for (const artifactId of [...this.subscribers.keys()]) this.clearArtifact(artifactId);
  }
}
