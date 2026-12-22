import { randomBytes } from "node:crypto";
import * as Y from "yjs";
import {
  diffLines,
  normalizeFilePath,
  type ClientWsMessage,
  type PresenceActor,
  type ServerWsMessage,
} from "@atelier/shared";
import type { AtelierRepository } from "../db/repository.js";

export interface WsClient {
  id: string;
  artifactId: string;
  send(data: string): void;
}

interface ArtifactRoom {
  artifactId: string;
  epoch: string;
  doc: Y.Doc;
  clients: Set<WsClient>;
  humanPresence: Map<string, PresenceActor>; // keyed by WsClient.id (zero multi-tab collision)
  clientAwareness: Map<string, string>; // latest base64 awareness frame per socket for instant replay
  dirtyHuman: boolean;
  /** When the oldest unsaved human edit arrived. */
  dirtySince: number;
  lastHumanLabel: string;
  checkpointTimer: ReturnType<typeof setTimeout> | null;
  evictTimer: ReturnType<typeof setTimeout> | null;
}

const AGENT_PRESENCE_TTL_MS = 45_000;
const HUMAN_CHECKPOINT_IDLE_MS = 4_000;
/** Someone typing without a pause still gets saved this often. */
const HUMAN_CHECKPOINT_MAX_WAIT_MS = 15_000;
const ROOM_IDLE_EVICT_MS = 60_000;

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

/**
 * Applies minimal line-level hunks onto a live Y.Text so edits at the top and
 * bottom of a file never wipe untouched concurrent human edits in the middle.
 */
export function applyMinimalDeltaToYText(ytext: Y.Text, nextContent: string): boolean {
  const current = ytext.toString();
  if (current === nextContent) return false;

  const currentLines = current.split("\n");
  const nextLines = nextContent.split("\n");

  // Fast character-level splice for single-line / small diffs
  if (currentLines.length <= 2 && nextLines.length <= 2) {
    let start = 0;
    const minLen = Math.min(current.length, nextContent.length);
    while (start < minLen && current.charCodeAt(start) === nextContent.charCodeAt(start)) start++;
    let endCur = current.length;
    let endNext = nextContent.length;
    while (
      endCur > start &&
      endNext > start &&
      current.charCodeAt(endCur - 1) === nextContent.charCodeAt(endNext - 1)
    ) {
      endCur--;
      endNext--;
    }
    if (endCur > start) ytext.delete(start, endCur - start);
    if (endNext > start) ytext.insert(start, nextContent.slice(start, endNext));
    return true;
  }

  // Multi-line hunk-by-hunk splice using shared LCS diff
  const hadTrailingNewlineCur = current.endsWith("\n");
  const hadTrailingNewlineNext = nextContent.endsWith("\n");
  const ops = diffLines(current, nextContent);

  let offset = 0;
  let i = 0;
  while (i < ops.length) {
    const op = ops[i]!;
    if (op.type === "context") {
      // Advance over this line + newline (unless final line without trailing newline)
      const isLastCur = op.oldLine === currentLines.length - (hadTrailingNewlineCur ? 1 : 0);
      offset += op.content.length + (isLastCur && !hadTrailingNewlineCur ? 0 : 1);
      i++;
      continue;
    }

    // Collect contiguous del/add hunk
    let delChars = 0;
    const adds: string[] = [];
    while (i < ops.length && ops[i]!.type !== "context") {
      const curOp = ops[i]!;
      if (curOp.type === "del") {
        const isLastCur =
          curOp.oldLine === currentLines.length - (hadTrailingNewlineCur ? 1 : 0);
        delChars += curOp.content.length + (isLastCur && !hadTrailingNewlineCur ? 0 : 1);
      } else if (curOp.type === "add") {
        adds.push(curOp.content);
      }
      i++;
    }

    const hasMore = i < ops.length;
    const insertText =
      adds.length === 0
        ? ""
        : adds.join("\n") + (hasMore || hadTrailingNewlineNext ? "\n" : "");

    // Clamp offset/delChars safely against current Y.Text length
    const curLen = ytext.length;
    const safeOffset = Math.min(offset, curLen);
    const safeDel = Math.min(delChars, curLen - safeOffset);
    if (safeDel > 0) ytext.delete(safeOffset, safeDel);
    if (insertText.length > 0) ytext.insert(safeOffset, insertText);
    offset = safeOffset + insertText.length;
  }

  // Final exact-equality guarantee (handles trailing newline edge cases)
  if (ytext.toString() !== nextContent) {
    const cur = ytext.toString();
    let s = 0;
    const min = Math.min(cur.length, nextContent.length);
    while (s < min && cur.charCodeAt(s) === nextContent.charCodeAt(s)) s++;
    let ec = cur.length;
    let en = nextContent.length;
    while (ec > s && en > s && cur.charCodeAt(ec - 1) === nextContent.charCodeAt(en - 1)) {
      ec--;
      en--;
    }
    if (ec > s) ytext.delete(s, ec - s);
    if (en > s) ytext.insert(s, nextContent.slice(s, en));
  }
  return true;
}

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
    for (const artifactId of [...this.rooms.keys()]) {
      try {
        this.flushHumanCheckpoint(artifactId);
      } catch (err) {
        console.error("[atelier] checkpoint error:", err);
      }
    }
  }

  dispose(): void {
    clearInterval(this.pruneInterval);
    this.flushAll();
    for (const room of this.rooms.values()) {
      if (room.checkpointTimer) clearTimeout(room.checkpointTimer);
      if (room.evictTimer) clearTimeout(room.evictTimer);
      room.doc.destroy();
    }
    this.rooms.clear();
    this.agentPresence.clear();
  }

  evictRoom(artifactId: string): void {
    const room = this.rooms.get(artifactId);
    if (room) {
      if (room.checkpointTimer) clearTimeout(room.checkpointTimer);
      if (room.evictTimer) clearTimeout(room.evictTimer);
      room.doc.destroy();
      this.rooms.delete(artifactId);
    }
    this.agentPresence.delete(artifactId);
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

    const doc = new Y.Doc();
    const filesMap = doc.getMap<Y.Text>("files");
    doc.transact(() => {
      for (const [path, content] of Object.entries(artifact.files)) {
        const yt = new Y.Text();
        yt.insert(0, content);
        filesMap.set(path, yt);
      }
    }, "hydrate");

    const room: ArtifactRoom = {
      artifactId: artifact.id,
      epoch: `ep_${randomBytes(6).toString("hex")}`,
      doc,
      clients: new Set(),
      humanPresence: new Map(),
      clientAwareness: new Map(),
      dirtyHuman: false,
      dirtySince: 0,
      lastHumanLabel: "Human",
      checkpointTimer: null,
      evictTimer: null,
    };

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "hydrate") return;
      const payload: ServerWsMessage = {
        type: "yjs_update",
        updateBase64: toBase64(update),
        origin: typeof origin === "string" ? origin : undefined,
      };
      const serialized = JSON.stringify(payload);
      for (const client of room.clients) {
        if (origin !== client.id) {
          try {
            client.send(serialized);
          } catch {
            // Socket cleanup handled on close
          }
        }
      }
    });

    this.rooms.set(artifact.id, room);
    return room;
  }

  private scheduleHumanCheckpoint(room: ArtifactRoom): void {
    if (room.checkpointTimer) clearTimeout(room.checkpointTimer);
    const overdueIn = room.dirtySince + HUMAN_CHECKPOINT_MAX_WAIT_MS - Date.now();
    room.checkpointTimer = setTimeout(() => {
      room.checkpointTimer = null;
      try {
        this.flushHumanCheckpoint(room.artifactId);
      } catch (err) {
        // The edits stay pending; try again rather than waiting for the next keystroke.
        console.error("[atelier] checkpoint error:", err);
        room.dirtySince = Date.now();
        this.scheduleHumanCheckpoint(room);
      }
    }, Math.max(0, Math.min(HUMAN_CHECKPOINT_IDLE_MS, overdueIn)));
  }

  flushHumanCheckpoint(artifactId: string, message?: string): boolean {
    const room = this.rooms.get(artifactId);
    if (!room || !room.dirtyHuman) return false;
    if (room.checkpointTimer) {
      clearTimeout(room.checkpointTimer);
      room.checkpointTimer = null;
    }
    const rawFiles = this.getLiveFiles(artifactId);
    if (!rawFiles || Object.keys(rawFiles).length === 0) return false;

    // Filter out any malformed file paths inserted by rogue WS peers
    const files: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawFiles)) {
      try {
        files[normalizeFilePath(k)] = v;
      } catch {
        // skip invalid key
      }
    }
    if (Object.keys(files).length === 0) return false;

    const existing = this.repo.getArtifact(artifactId);
    if (!existing) return false;

    const same =
      Object.keys(files).length === Object.keys(existing.files).length &&
      Object.entries(files).every(([k, v]) => existing.files[k] === v);
    if (same) {
      room.dirtyHuman = false;
      return false;
    }

    const updated = this.repo.updateArtifact(artifactId, {
      files,
      replaceAll: true,
      authorType: "human",
      authorLabel: room.lastHumanLabel,
      message: message ?? "Live collaborative edit",
    });
    // Only now: a failed write (full disk) must leave the edits pending.
    room.dirtyHuman = false;
    if (updated) {
      this.broadcastEvent(
        artifactId,
        "revision_created",
        updated.artifact.latestVersion,
        room.lastHumanLabel
      );
      this.onHumanRevision?.(
        artifactId,
        updated.artifact.latestVersion,
        room.lastHumanLabel,
        message ?? "Live collaborative edit"
      );
      return true;
    }
    return false;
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

  syncExternalFilesToRoom(
    artifactId: string,
    nextFiles: Record<string, string>,
    origin = "server"
  ): void {
    const room = this.rooms.get(artifactId);
    if (!room) return;
    if (room.checkpointTimer) {
      clearTimeout(room.checkpointTimer);
      room.checkpointTimer = null;
    }
    room.dirtyHuman = false;

    const filesMap = room.doc.getMap<Y.Text>("files");
    room.doc.transact(() => {
      for (const [path, content] of Object.entries(nextFiles)) {
        const existingText = filesMap.get(path);
        if (existingText) {
          applyMinimalDeltaToYText(existingText, content);
        } else {
          const yt = new Y.Text();
          yt.insert(0, content);
          filesMap.set(path, yt);
        }
      }
      for (const existingKey of Array.from(filesMap.keys())) {
        if (!(existingKey in nextFiles)) {
          filesMap.delete(existingKey);
        }
      }
    }, origin);
  }

  private sendInit(room: ArtifactRoom, client: WsClient): void {
    const artifact = this.repo.getArtifact(room.artifactId);
    const state = Y.encodeStateAsUpdate(room.doc);
    const initMsg: ServerWsMessage = {
      type: "init",
      artifactId: room.artifactId,
      roomEpoch: room.epoch,
      selfActorId: client.id,
      yjsStateBase64: toBase64(state),
      presence: this.getPresence(room.artifactId),
      latestVersion: artifact?.latestVersion ?? 1,
    };
    client.send(JSON.stringify(initMsg));
  }

  join(client: WsClient): boolean {
    const room = this.getOrCreateRoom(client.artifactId);
    if (!room) return false;
    room.clients.add(client);

    this.sendInit(room, client);
    // Immediately replay existing peers' Yjs awareness so remote cursors appear on join
    for (const [peerId, updateBase64] of room.clientAwareness.entries()) {
      if (peerId === client.id) continue;
      try {
        client.send(
          JSON.stringify({
            type: "awareness_update",
            updateBase64,
          } satisfies ServerWsMessage)
        );
      } catch {
        // ignore
      }
    }
    return true;
  }

  leave(client: WsClient): void {
    const room = this.rooms.get(client.artifactId);
    if (!room) return;
    const departing = room.humanPresence.get(client.id);
    room.clients.delete(client);
    room.humanPresence.delete(client.id);
    room.clientAwareness.delete(client.id);
    this.broadcastPresence(room);
    if (departing?.awarenessClientId !== undefined) {
      const leftMsg = JSON.stringify({
        type: "peer_left",
        awarenessClientId: departing.awarenessClientId,
      } satisfies ServerWsMessage);
      for (const peer of room.clients) {
        try {
          peer.send(leftMsg);
        } catch {
          // ignore
        }
      }
    }

    if (room.clients.size === 0) {
      try {
        this.flushHumanCheckpoint(room.artifactId);
      } catch {
        // ignore
      }
      if (room.evictTimer) clearTimeout(room.evictTimer);
      room.evictTimer = setTimeout(() => {
        const r = this.rooms.get(room.artifactId);
        if (r && r.clients.size === 0) {
          r.doc.destroy();
          this.rooms.delete(r.artifactId);
        }
      }, ROOM_IDLE_EVICT_MS);
      if (typeof room.evictTimer.unref === "function") {
        room.evictTimer.unref();
      }
    }
  }

  handleClientMessage(client: WsClient, raw: string): void {
    const room = this.rooms.get(client.artifactId);
    if (!room) return;
    if (raw.length > 2 * 1024 * 1024) return; // Guard against oversized WS frames

    let msg: ClientWsMessage;
    try {
      msg = JSON.parse(raw) as ClientWsMessage;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      client.send(JSON.stringify({ type: "pong" } satisfies ServerWsMessage));
      return;
    }

    if (msg.type === "yjs_sync_step1") {
      if (msg.roomEpoch !== room.epoch) {
        this.sendInit(room, client);
        return;
      }
      try {
        const sv = fromBase64(msg.stateVectorBase64);
        const diff = Y.encodeStateAsUpdate(room.doc, sv);
        if (diff.byteLength > 2) {
          client.send(
            JSON.stringify({
              type: "yjs_update",
              updateBase64: toBase64(diff),
              origin: "sync",
            } satisfies ServerWsMessage)
          );
        }
      } catch {
        // ignore malformed vector
      }
      return;
    }

    if (msg.type === "yjs_update") {
      // CRITICAL DATA-INTEGRITY GUARD:
      // Reject any update from a stale/evicted Y.Doc epoch (or legacy tab without roomEpoch)
      // so sleeping mobile/desktop tabs can NEVER overwrite a newer revision with stale state!
      if (msg.roomEpoch !== room.epoch) {
        this.sendInit(room, client);
        return;
      }
      try {
        const before = this.getLiveFiles(room.artifactId);
        const update = fromBase64(msg.updateBase64);
        Y.applyUpdate(room.doc, update, client.id);
        const after = this.getLiveFiles(room.artifactId);
        const changed =
          before !== null &&
          after !== null &&
          (Object.keys(before).length !== Object.keys(after).length ||
            Object.entries(after).some(([k, v]) => before[k] !== v));
        if (changed) {
          if (!room.dirtyHuman) room.dirtySince = Date.now();
          room.dirtyHuman = true;
          this.scheduleHumanCheckpoint(room);
        }
      } catch {
        // ignore malformed binary CRDT update
      }
      return;
    }

    if (msg.type === "awareness_update") {
      if (typeof msg.updateBase64 !== "string" || msg.updateBase64.length === 0) return;
      room.clientAwareness.set(client.id, msg.updateBase64);
      const payload = JSON.stringify({
        type: "awareness_update",
        updateBase64: msg.updateBase64,
      } satisfies ServerWsMessage);
      for (const peer of room.clients) {
        if (peer.id !== client.id) {
          try {
            peer.send(payload);
          } catch {
            // ignore
          }
        }
      }
      return;
    }

    if (msg.type === "presence_update" && msg.actor && typeof msg.actor === "object") {
      const safeLabel = String(msg.actor.label ?? "Human").slice(0, 60) || "Human";
      room.lastHumanLabel = safeLabel;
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
    if (!room || room.clients.size === 0) return;
    const msg: ServerWsMessage = {
      type: "artifact_event",
      event,
      artifactId,
      version,
      actorLabel,
    };
    const serialized = JSON.stringify(msg);
    for (const client of room.clients) {
      try {
        client.send(serialized);
      } catch {
        // ignore closed sockets
      }
    }
  }

  private broadcastPresence(room: ArtifactRoom): void {
    if (room.clients.size === 0) return;
    const msg: ServerWsMessage = {
      type: "presence_state",
      presence: this.getPresence(room.artifactId),
    };
    const serialized = JSON.stringify(msg);
    for (const client of room.clients) {
      try {
        client.send(serialized);
      } catch {
        // ignore
      }
    }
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
