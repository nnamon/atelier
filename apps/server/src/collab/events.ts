import type { AuthorType } from "@atelier/shared";

export type ArtifactEventType =
  | "annotation_created"
  | "annotation_replied"
  | "annotation_resolved"
  | "feedback_dispatched"
  | "revision_created";

export const ALL_EVENT_TYPES: ReadonlySet<ArtifactEventType> = new Set([
  "annotation_created",
  "annotation_replied",
  "annotation_resolved",
  "feedback_dispatched",
  "revision_created",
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
}

const MAX_BUFFER_PER_ARTIFACT = 100;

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

export class ArtifactEventBus {
  private seqCounter = 0;
  private subCounter = 0;
  private readonly buffers = new Map<string, ArtifactEventRecord[]>();
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  getCursor(artifactId: string): number {
    const buf = this.buffers.get(artifactId);
    if (!buf || buf.length === 0) return this.seqCounter;
    return buf[buf.length - 1]!.seq;
  }

  getSince(
    artifactId: string,
    afterSeq: number,
    types: ReadonlySet<ArtifactEventType>,
    includeAgent: boolean
  ): ArtifactEventRecord[] {
    const buf = this.buffers.get(artifactId);
    if (!buf || buf.length === 0) return [];
    return buf.filter(
      (ev) =>
        ev.seq > afterSeq &&
        types.has(ev.type) &&
        (includeAgent || ev.authorType !== "agent")
    );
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
    const event: ArtifactEventRecord = {
      seq: ++this.seqCounter,
      artifactId,
      type: input.type,
      authorType: input.authorType,
      authorLabel: input.authorLabel,
      createdAt: new Date().toISOString(),
      payload: input.payload,
    };

    let buf = this.buffers.get(artifactId);
    if (!buf) {
      buf = [];
      this.buffers.set(artifactId, buf);
    }
    buf.push(event);
    if (buf.length > MAX_BUFFER_PER_ARTIFACT) {
      buf.splice(0, buf.length - MAX_BUFFER_PER_ARTIFACT);
    }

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
    }
  ): { watcherId: string; unsubscribe: () => void } {
    const watcherId = `watch_${++this.subCounter}`;
    const sub: Subscriber = {
      id: watcherId,
      artifactId,
      agentLabel: opts.agentLabel,
      types: opts.types,
      includeAgent: opts.includeAgent,
      onEvent: opts.onEvent,
    };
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

  clearArtifact(artifactId: string): void {
    this.buffers.delete(artifactId);
    this.subscribers.delete(artifactId);
  }
}
