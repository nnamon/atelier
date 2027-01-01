import { randomBytes } from "node:crypto";
import * as Y from "yjs";
import {
  hasSameFiles,
  normalizeFilePath,
  replaceFiles,
  type ClientWsMessage,
  type PresenceActor,
  type SaveState,
  type ServerWsMessage,
} from "@atelier/shared";
import { storageProblem } from "../db/errors.js";
import type { AtelierRepository } from "../db/repository.js";

export interface WsClient {
  id: string;
  artifactId: string;
  send(data: string): void;
  /** Whether a lot of what was sent to it is still waiting for its network. */
  isBehind?(): boolean;
  close?(): void;
}

interface ArtifactRoom {
  artifactId: string;
  /** Names the document. Copies with the same epoch merge without losing or repeating anything. */
  epoch: string;
  doc: Y.Doc;
  clients: Set<WsClient>;
  /** Clients that skipped updates, with what they had until then. */
  behind: Map<WsClient, Uint8Array>;
  /** Clients that were asked to send everything again. */
  resyncing: Set<WsClient>;
  humanPresence: Map<string, PresenceActor>; // keyed by WsClient.id (zero multi-tab collision)
  clientAwareness: Map<string, string>; // latest base64 awareness frame per socket for instant replay
  /** People made edits that are not in a version yet. */
  isDirty: boolean;
  /** When the oldest of them arrived. */
  dirtySince: number;
  /** Why the last attempt to save them failed. */
  saveError: string | null;
  /** Consecutive failed saves that were not storage errors. */
  failures: number;
  lastEditor: string;
  checkpointTimer: ReturnType<typeof setTimeout> | null;
  evictTimer: ReturnType<typeof setTimeout> | null;
}

const AGENT_PRESENCE_TTL_MS = 45_000;
const HUMAN_CHECKPOINT_IDLE_MS = 4_000;
/** Someone typing without a pause still gets saved this often. */
const HUMAN_CHECKPOINT_MAX_WAIT_MS = 15_000;
const ROOM_IDLE_EVICT_MS = 60_000;
/** Storage errors are retried until they stop. After this many other errors in a row, the next attempt waits for another edit. */
const MAX_SAVE_FAILURES = 5;
/** A document this much larger than four times its text is mostly history. */
const MAX_DOC_OVERHEAD = 4 * 1024 * 1024;

const newEpoch = () => `ep_${randomBytes(6).toString("hex")}`;

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function readDoc(state: Uint8Array): Y.Doc | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return doc;
  } catch {
    return null;
  }
}

/** Makes the document hold exactly these files. What did not change is not touched, so cursors and edits there stay put. */
function writeFiles(doc: Y.Doc, files: Record<string, string>, origin: string): void {
  doc.transact(() => replaceFiles(doc.getMap<Y.Text>("files"), files, (content) => new Y.Text(content)), origin);
}

/** Whether the document has changes that build on one that never arrived. They have no effect until it does. */
const isIncomplete = ({ store }: Y.Doc) => store.pendingStructs !== null || store.pendingDs !== null;

const saveStateOf = ({ isDirty, saveError }: ArtifactRoom): SaveState => ({
  isSaved: !isDirty,
  ...(saveError ? { error: saveError } : {}),
});

/**
 * The live editing side of every open artifact.
 *
 * Each has one Yjs document, stored next to its versions, so a tab that was cut off can always bring back what it has:
 * after a restart the document still has the same epoch. For that to work, a change made here (an agent's update, a
 * restored version) must be stored before a tab sees it, and people's edits are only stored as part of a version.
 */
export class CollabHub {
  private readonly rooms = new Map<string, ArtifactRoom>();
  // Lightweight agent presence map so MCP calls never allocate Y.Docs when no browsers are open
  private readonly agentPresence = new Map<string, Map<string, PresenceActor>>();
  private readonly pruneInterval: ReturnType<typeof setInterval>;

  /** Called when an artifact gains or loses its last live agent. */
  onPresenceChange?: () => void;
  /** Called after idle/forced checkpoints turn live human edits into a revision. */
  onHumanRevision?: (artifactId: string, version: number, authorLabel: string, message: string) => void;

  constructor(private readonly repo: AtelierRepository) {
    this.pruneInterval = setInterval(() => this.pruneExpiredAgentPresence(), 10_000);
    if (typeof this.pruneInterval.unref === "function") {
      this.pruneInterval.unref();
    }
  }

  /** Saves every room's pending edits. One failing room never stops the others. */
  flushAll(): void {
    for (const room of [...this.rooms.values()]) this.autosave(room);
  }

  private autosave(room: ArtifactRoom): void {
    // Half an edit is not worth a version. The tab that made it is sending the rest.
    if (isIncomplete(room.doc)) return;
    try {
      this.flushHumanCheckpoint(room.artifactId);
    } catch (err) {
      console.error("[atelier] could not save live edits:", err);
    }
  }

  dispose(): void {
    clearInterval(this.pruneInterval);
    this.flushAll();
    for (const room of [...this.rooms.values()]) this.closeRoom(room);
    this.agentPresence.clear();
  }

  /** Ends live editing, e.g. because the artifact went to Trash. */
  evictRoom(artifactId: string): void {
    const room = this.rooms.get(artifactId);
    if (room) {
      this.closeRoom(room);
      for (const client of room.clients) client.close?.();
    }
    this.agentPresence.delete(artifactId);
  }

  private closeRoom(room: ArtifactRoom): void {
    if (room.checkpointTimer) clearTimeout(room.checkpointTimer);
    if (room.evictTimer) clearTimeout(room.evictTimer);
    room.doc.destroy();
    this.rooms.delete(room.artifactId);
  }

  private getOrCreateRoom(artifactId: string): ArtifactRoom | null {
    const existing = this.rooms.get(artifactId);
    if (existing) {
      if (existing.evictTimer) {
        clearTimeout(existing.evictTimer);
        existing.evictTimer = null;
      }
      return existing;
    }

    const artifact = this.repo.getArtifact(artifactId);
    if (!artifact) return null;

    const stored = this.repo.collabDocs.read(artifact.id);
    const storedDoc = stored && readDoc(stored.state);
    const doc = storedDoc ?? new Y.Doc();
    const room: ArtifactRoom = {
      artifactId: artifact.id,
      epoch: storedDoc ? stored!.epoch : newEpoch(),
      doc,
      clients: new Set(),
      behind: new Map(),
      resyncing: new Set(),
      humanPresence: new Map(),
      clientAwareness: new Map(),
      isDirty: false,
      dirtySince: 0,
      saveError: null,
      failures: 0,
      lastEditor: "Human",
      checkpointTimer: null,
      evictTimer: null,
    };

    doc.on("update", (update: Uint8Array, origin: unknown, _doc: Y.Doc, change: Y.Transaction) => {
      if (typeof origin !== "string") {
        const editor = origin as WsClient;
        this.markDirty(room, editor);
        this.broadcastUpdate(room, update, change, editor);
      } else if (this.store(room)) {
        this.broadcastUpdate(room, update, change);
      } else {
        // After a restart this change would be made again, as a second copy. A new epoch keeps the two apart.
        room.epoch = newEpoch();
        for (const client of room.clients) this.sendInit(room, client);
      }
    });

    this.rooms.set(artifact.id, room);
    // Fills a new document, or adds the versions made while nobody had this one open.
    writeFiles(doc, artifact.files, "load");
    return room;
  }

  private store(room: ArtifactRoom): boolean {
    try {
      this.repo.collabDocs.save(room.artifactId, { epoch: room.epoch, state: Y.encodeStateAsUpdate(room.doc) });
      return true;
    } catch (err) {
      console.error("[atelier] could not store the live document:", err);
      return false;
    }
  }

  private send(client: WsClient, message: ServerWsMessage): void {
    this.deliver(client, JSON.stringify(message));
  }

  private broadcast(room: ArtifactRoom, message: ServerWsMessage, except?: WsClient): void {
    if (room.clients.size === 0) return;
    const data = JSON.stringify(message);
    for (const client of room.clients) {
      if (client !== except) this.deliver(client, data);
    }
  }

  private deliver(client: WsClient, data: string): void {
    try {
      client.send(data);
    } catch {
      // The connection is gone, and its close event cleans up.
    }
  }

  private broadcastUpdate(room: ArtifactRoom, update: Uint8Array, change: Y.Transaction, except?: WsClient): void {
    let data: string | undefined;
    for (const client of room.clients) {
      if (client === except) continue;
      if (client.isBehind?.()) {
        // Queueing every version of a large document for a slow phone would never end, so it gets them all at once later.
        if (!room.behind.has(client)) room.behind.set(client, Y.encodeStateVector(change.beforeState));
      } else if (room.behind.has(client)) {
        this.catchUp(client);
      } else {
        data ??= JSON.stringify({
          type: "yjs_update",
          updateBase64: toBase64(update),
          origin: typeof change.origin === "string" ? change.origin : undefined,
        } satisfies ServerWsMessage);
        this.deliver(client, data);
      }
    }
  }

  /** Call when a client's network has room again. Sends what it skipped as one update. */
  catchUp(client: WsClient): void {
    const room = this.rooms.get(client.artifactId);
    const had = room?.behind.get(client);
    if (!room || !had || client.isBehind?.()) return;
    room.behind.delete(client);
    this.send(client, {
      type: "yjs_update",
      updateBase64: toBase64(Y.encodeStateAsUpdate(room.doc, had)),
      origin: "sync",
    });
  }

  private markDirty(room: ArtifactRoom, editor: WsClient): void {
    room.lastEditor = room.humanPresence.get(editor.id)?.label ?? room.lastEditor;
    if (!room.isDirty) {
      room.isDirty = true;
      room.dirtySince = Date.now();
      this.broadcast(room, { type: "save_state", ...saveStateOf(room) });
    }
    this.scheduleHumanCheckpoint(room);
  }

  private markSaved(room: ArtifactRoom): void {
    const wasSaved = !room.isDirty && !room.saveError;
    room.isDirty = false;
    room.saveError = null;
    room.failures = 0;
    if (room.checkpointTimer) clearTimeout(room.checkpointTimer);
    room.checkpointTimer = null;
    if (!wasSaved) this.broadcast(room, { type: "save_state", ...saveStateOf(room) });
  }

  private scheduleHumanCheckpoint(room: ArtifactRoom): void {
    if (room.checkpointTimer) clearTimeout(room.checkpointTimer);
    const overdueIn = room.dirtySince + HUMAN_CHECKPOINT_MAX_WAIT_MS - Date.now();
    room.checkpointTimer = setTimeout(() => {
      room.checkpointTimer = null;
      this.autosave(room);
    }, Math.max(0, Math.min(HUMAN_CHECKPOINT_IDLE_MS, overdueIn)));
  }

  /** Saves people's edits as a version, if there are any. Throws when that fails; the edits then stay pending. */
  flushHumanCheckpoint(artifactId: string, message = "Live collaborative edit"): boolean {
    const room = this.rooms.get(artifactId);
    if (!room?.isDirty) return false;
    const files = this.getLiveFiles(artifactId)!;
    if (Object.keys(files).length === 0) return false;

    let version: number | null;
    try {
      version = this.repo.transaction(() => {
        const current = this.repo.getArtifact(artifactId);
        if (!current) return null;
        this.repo.collabDocs.save(artifactId, { epoch: room.epoch, state: Y.encodeStateAsUpdate(room.doc) });
        if (hasSameFiles(files, current.files)) return null;
        return this.repo.updateArtifact(artifactId, {
          files,
          replaceAll: true,
          authorType: "human",
          authorLabel: room.lastEditor,
          message,
        })!.artifact.latestVersion;
      });
    } catch (err) {
      const problem = storageProblem(err);
      room.saveError = problem ?? "the server could not store it";
      room.failures = problem ? 0 : room.failures + 1;
      this.broadcast(room, { type: "save_state", ...saveStateOf(room) });
      room.dirtySince = Date.now();
      // Try again without waiting for the next keystroke.
      if (room.failures < MAX_SAVE_FAILURES) this.scheduleHumanCheckpoint(room);
      throw err;
    }
    this.markSaved(room);
    if (version === null) return false;
    this.broadcastEvent(artifactId, "revision_created", version, room.lastEditor);
    this.onHumanRevision?.(artifactId, version, room.lastEditor, message);
    return true;
  }

  getLiveFiles(artifactId: string): Record<string, string> | null {
    const room = this.rooms.get(artifactId);
    if (!room) return null;
    const filesMap = room.doc.getMap<Y.Text>("files");
    const out: Record<string, string> = {};
    filesMap.forEach((ytext, key) => {
      try {
        out[normalizeFilePath(key)] = ytext.toString();
      } catch {
        // ignore invalid key
      }
    });
    return out;
  }

  /** Brings open editors to the files of a version that was just saved. Call `flushHumanCheckpoint` before making it. */
  syncExternalFilesToRoom(artifactId: string, nextFiles: Record<string, string>, origin = "server"): void {
    const room = this.rooms.get(artifactId);
    if (!room) return;
    writeFiles(room.doc, nextFiles, origin);
    this.markSaved(room);
  }

  private sendInit(room: ArtifactRoom, client: WsClient): void {
    room.behind.delete(client);
    this.send(client, {
      type: "init",
      artifactId: room.artifactId,
      roomEpoch: room.epoch,
      selfActorId: client.id,
      yjsStateBase64: toBase64(Y.encodeStateAsUpdate(room.doc)),
      presence: this.getPresence(room.artifactId),
      latestVersion: this.repo.findArtifactRow(room.artifactId)?.latest_version ?? 1,
      ...saveStateOf(room),
    });
  }

  join(client: WsClient): boolean {
    const room = this.getOrCreateRoom(client.artifactId);
    if (!room) return false;
    room.clients.add(client);

    this.sendInit(room, client);
    // Immediately replay existing peers' Yjs awareness so remote cursors appear on join
    for (const [peerId, updateBase64] of room.clientAwareness.entries()) {
      if (peerId !== client.id) this.send(client, { type: "awareness_update", updateBase64 });
    }
    return true;
  }

  leave(client: WsClient): void {
    const room = this.rooms.get(client.artifactId);
    if (!room?.clients.delete(client)) return;
    const departing = room.humanPresence.get(client.id);
    room.behind.delete(client);
    room.resyncing.delete(client);
    room.humanPresence.delete(client.id);
    room.clientAwareness.delete(client.id);
    this.broadcastPresence(room);
    if (departing?.awarenessClientId !== undefined) {
      this.broadcast(room, { type: "peer_left", awarenessClientId: departing.awarenessClientId });
    }

    if (room.clients.size > 0) return;
    this.autosave(room);
    this.scheduleEviction(room);
  }

  private scheduleEviction(room: ArtifactRoom): void {
    if (room.evictTimer) clearTimeout(room.evictTimer);
    room.evictTimer = setTimeout(() => {
      // Edits that could not be saved, e.g. because the disk is full, may exist nowhere else.
      const canBeSaved = room.failures < MAX_SAVE_FAILURES && !isIncomplete(room.doc);
      if (room.isDirty && canBeSaved) return this.scheduleEviction(room);
      if (room.isDirty) console.error(`[atelier] closed the live document of ${room.artifactId} with edits that could not be saved`);
      const textLength = Object.values(this.getLiveFiles(room.artifactId)!).reduce((sum, text) => sum + text.length, 0);
      if (Y.encodeStateAsUpdate(room.doc).length > 4 * textLength + MAX_DOC_OVERHEAD) {
        this.repo.collabDocs.remove(room.artifactId);
      }
      this.closeRoom(room);
    }, ROOM_IDLE_EVICT_MS);
    room.evictTimer.unref?.();
  }

  handleClientMessage(client: WsClient, raw: string): void {
    const room = this.rooms.get(client.artifactId);
    if (!room?.clients.has(client)) {
      // Left over from before the artifact went to Trash. Its tab has to connect again to be heard.
      client.close?.();
      return;
    }

    let msg: ClientWsMessage;
    try {
      msg = JSON.parse(raw) as ClientWsMessage;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      this.send(client, { type: "pong" });
      return;
    }

    if (msg.type === "yjs_sync_step1") {
      if (msg.roomEpoch !== room.epoch) {
        this.sendInit(room, client);
        return;
      }
      try {
        const missing = Y.encodeStateAsUpdate(room.doc, fromBase64(msg.stateVectorBase64));
        if (missing.byteLength > 2) {
          this.send(client, { type: "yjs_update", updateBase64: toBase64(missing), origin: "sync" });
        }
      } catch {
        // ignore malformed vector
      }
      return;
    }

    if (msg.type === "yjs_update") {
      // Changes to another document would land in the wrong places, or bring back what a newer version removed.
      if (msg.roomEpoch !== room.epoch) {
        this.sendInit(room, client);
        return;
      }
      try {
        Y.applyUpdate(room.doc, fromBase64(msg.updateBase64), client);
      } catch (err) {
        console.error("[atelier] ignored a malformed edit:", err);
        return;
      }
      if (!isIncomplete(room.doc)) {
        room.resyncing.delete(client);
      } else if (!room.resyncing.has(client)) {
        // On `init` a tab sends everything the server is missing.
        room.resyncing.add(client);
        this.sendInit(room, client);
        return;
      }
      if (typeof msg.seq === "number") this.send(client, { type: "yjs_ack", seq: msg.seq });
      return;
    }

    if (msg.type === "awareness_update") {
      if (typeof msg.updateBase64 !== "string" || msg.updateBase64.length === 0) return;
      room.clientAwareness.set(client.id, msg.updateBase64);
      this.broadcast(room, { type: "awareness_update", updateBase64: msg.updateBase64 }, client);
      return;
    }

    if (msg.type === "presence_update" && msg.actor && typeof msg.actor === "object") {
      const safeLabel = String(msg.actor.label ?? "Human").slice(0, 60) || "Human";
      // Server-enforced actorId per socket & actorType="human" (prevents spoofing & multi-tab collision)
      room.humanPresence.set(client.id, {
        actorId: client.id,
        actorType: "human",
        label: safeLabel,
        color:
          typeof msg.actor.color === "string" && /^#[0-9a-fA-F]{6}$/.test(msg.actor.color)
            ? msg.actor.color
            : "#2563EB",
        activeView: msg.actor.activeView ?? "canvas",
        activeFile: typeof msg.actor.activeFile === "string" ? msg.actor.activeFile.slice(0, 200) : undefined,
        activeLine:
          typeof msg.actor.activeLine === "number" &&
          Number.isInteger(msg.actor.activeLine) &&
          msg.actor.activeLine >= 1
            ? msg.actor.activeLine
            : undefined,
        activeSection:
          typeof msg.actor.activeSection === "string"
            ? msg.actor.activeSection.slice(0, 120)
            : undefined,
        slideIndex: typeof msg.actor.slideIndex === "number" ? msg.actor.slideIndex : undefined,
        pointerPct:
          msg.actor.pointerPct &&
          typeof msg.actor.pointerPct.x === "number" &&
          typeof msg.actor.pointerPct.y === "number"
            ? { x: msg.actor.pointerPct.x, y: msg.actor.pointerPct.y }
            : undefined,
        awarenessClientId:
          typeof msg.actor.awarenessClientId === "number" &&
          Number.isInteger(msg.actor.awarenessClientId)
            ? msg.actor.awarenessClientId
            : undefined,
        status: typeof msg.actor.status === "string" ? msg.actor.status.slice(0, 120) : undefined,
        updatedAt: Date.now(),
      });
      this.broadcastPresence(room);
    }
  }

  touchAgentPresence(
    artifactId: string,
    opts: {
      actorId?: string;
      label?: string;
      status: string;
      activeFile?: string;
      activeLine?: number;
      activeSection?: string;
      activeView?: PresenceActor["activeView"];
    }
  ): void {
    const isNewAgent = !this.agentPresence.has(artifactId);
    if (isNewAgent) queueMicrotask(() => this.onPresenceChange?.());
    const actorId = opts.actorId ?? `agent:${opts.label ?? "T3 Agent"}`;
    let map = this.agentPresence.get(artifactId);
    if (!map) {
      map = new Map();
      this.agentPresence.set(artifactId, map);
    }
    map.set(actorId, {
      actorId,
      actorType: "agent",
      label: opts.label ?? "T3 Agent",
      color: "#16A34A",
      activeView: opts.activeView ?? (opts.activeFile ? "code" : "canvas"),
      activeFile: opts.activeFile,
      activeLine: opts.activeLine,
      activeSection: opts.activeSection,
      status: opts.status,
      updatedAt: Date.now(),
    });

    const room = this.rooms.get(artifactId);
    if (room) {
      this.broadcastPresence(room);
    }
  }

  removeAgentPresence(artifactId: string, actorId: string): void {
    const map = this.agentPresence.get(artifactId);
    if (!map || !map.delete(actorId)) return;
    if (map.size === 0) {
      this.agentPresence.delete(artifactId);
      this.onPresenceChange?.();
    }
    const room = this.rooms.get(artifactId);
    if (room) {
      this.broadcastPresence(room);
    }
  }

  /** Artifacts with someone on them right now, for live badges in the library. */
  getActiveArtifacts(): Record<string, { agents: string[]; humans: number }> {
    const out: Record<string, { agents: string[]; humans: number }> = {};
    for (const [id, agents] of this.agentPresence) {
      out[id] = { agents: Array.from(agents.values(), (a) => a.label), humans: 0 };
    }
    for (const [id, room] of this.rooms) {
      if (room.humanPresence.size === 0) continue;
      (out[id] ??= { agents: [], humans: 0 }).humans = room.humanPresence.size;
    }
    return out;
  }

  getPresence(artifactId: string): PresenceActor[] {
    const room = this.rooms.get(artifactId);
    const agents = this.agentPresence.get(artifactId);
    const list: PresenceActor[] = [];
    if (agents) {
      for (const a of agents.values()) list.push(a);
    }
    if (room) {
      for (const h of room.humanPresence.values()) list.push(h);
    }
    return list.sort((a, b) => {
      if (a.actorType !== b.actorType) return a.actorType === "agent" ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }

  broadcastEvent(
    artifactId: string,
    event: Extract<ServerWsMessage, { type: "artifact_event" }>["event"],
    version?: number,
    actorLabel?: string
  ): void {
    const room = this.rooms.get(artifactId);
    if (room) this.broadcast(room, { type: "artifact_event", event, artifactId, version, actorLabel });
  }

  /** An entry of `atelier.storage` is new, changed or gone. */
  broadcastStorage(artifactId: string, key: string, from?: string): void {
    const room = this.rooms.get(artifactId);
    if (room) this.broadcast(room, { type: "artifact_event", event: "kv_updated", artifactId, key, from });
  }

  private broadcastPresence(room: ArtifactRoom): void {
    if (room.clients.size === 0) return;
    this.broadcast(room, { type: "presence_state", presence: this.getPresence(room.artifactId) });
  }

  private pruneExpiredAgentPresence(): void {
    const cutoff = Date.now() - AGENT_PRESENCE_TTL_MS;
    for (const [artifactId, map] of this.agentPresence.entries()) {
      let changed = false;
      for (const [id, actor] of map.entries()) {
        if (actor.updatedAt < cutoff) {
          map.delete(id);
          changed = true;
        }
      }
      if (map.size === 0) {
        this.agentPresence.delete(artifactId);
        this.onPresenceChange?.();
      }
      if (changed) {
        const room = this.rooms.get(artifactId);
        if (room) this.broadcastPresence(room);
      }
    }
  }
}
