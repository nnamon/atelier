import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import {
  MAX_WS_MESSAGE_LENGTH,
  lookUp,
  mergeFiles,
  replaceFiles,
  type ClientWsMessage,
  type PresenceActor,
  type ServerWsMessage,
} from "@atelier/shared";
import { ANSWER_MS, LiveSocket } from "./liveSocket.js";

type Files = Record<string, string>;
export type LocalPresence = Omit<PresenceActor, "updatedAt" | "actorType">;
type ArtifactEvent = Extract<ServerWsMessage, { type: "artifact_event" }>;

/** What stands between the text typed here and a saved version. */
export type CollabTrouble =
  | { kind: "offline" | "signed-out" | "too-large" }
  /** The server answers requests, but no WebSocket gets through to it. */
  | { kind: "blocked" }
  /** The server has the text but cannot store it. */
  | { kind: "not-saved"; reason: string };

export interface CollabState {
  isConnected: boolean;
  /** The artifact's text with every edit so far, or null until it has arrived. It stays while offline. */
  files: Files | null;
  /** Goes up when the document was replaced, so editors have to bind to the new one. */
  generation: number;
  awareness: Awareness | null;
  presence: PresenceActor[];
  selfActorId: string | null;
  /** Someone's edits are not in a version yet. */
  hasUnsaved: boolean;
  /** Edits made here have been waiting to reach the server for a while. */
  hasUnsent: boolean;
  trouble: CollabTrouble | null;
}

export const NOT_CONNECTED: CollabState = {
  isConnected: false,
  files: null,
  generation: 0,
  awareness: null,
  presence: [],
  selfActorId: null,
  hasUnsaved: false,
  hasUnsent: false,
  trouble: null,
};

export interface CollabSessionOptions {
  artifactId: string;
  presence: LocalPresence;
  openSocket: () => WebSocket;
  onState: (state: CollabState) => void;
  onArtifactEvent: (event: ArtifactEvent["event"], details?: Pick<ArtifactEvent, "key" | "from">) => void;
  /** Anything about the artifact may have changed: there was a break, or there is no live connection to hear of it. */
  onCatchUp: () => void;
  /** Asks the server with an ordinary request whether this artifact can be opened now. */
  probe: () => Promise<"ready" | "unreachable" | "signed-out" | "trashed">;
}

/** The slowest upload that still counts as progress. */
const BYTES_PER_MS = 50;
/** Shorter interruptions are not worth mentioning. */
const OFFLINE_AFTER_MS = 3_000;
const UNSENT_AFTER_MS = 1_000;

const STASH_PREFIX = "atelier_unsent:";
const STASH_EVERY_MS = 500;
const STASH_MAX_AGE_MS = 30 * 86_400_000;
const STASH_MAX_BYTES = 1_500_000;

/** Unsaved edits of one tab, as they are kept in the browser. */
interface Stash {
  epoch: string | null;
  at: number;
  update: string;
  /** The tab is gone, so another one has to send them. */
  isLeft: boolean;
}

/** Marks changes that came from the server. All others were made here and have to reach it. */
const REMOTE = "remote";

function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(parts.join(""));
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Whether the document contains insertions that a copy with this state vector lacks. */
function hasMoreThan(doc: Y.Doc, vector: Uint8Array): boolean {
  const theirs = Y.decodeStateVector(vector);
  return [...Y.decodeStateVector(Y.encodeStateVector(doc))].some(([client, clock]) => clock > (theirs.get(client) ?? 0));
}

/**
 * This tab's copy of an artifact's text, and its connection to the server.
 *
 * What is typed here must never get lost. Each change is numbered, the server confirms the number it has, and says when
 * that is saved. After any interruption the tab sends everything the server is missing. Until a change is saved it is
 * also kept in the browser, in case the tab closes first.
 */
export class CollabSession {
  private doc!: Y.Doc;
  private awareness!: Awareness;
  private files: Files = {};
  private epoch: string | null = null;
  private generation = 0;

  private readonly connection: LiveSocket<ServerWsMessage>;
  /** The server's document has arrived on this connection. No edits may be sent before. */
  private isReady = false;
  private isClosed = false;

  /** Changes made here so far, and up to which one they were sent, confirmed and saved. */
  private changeSeq = 0;
  private sentSeq = 0;
  private ackedSeq = 0;
  private savedSeq = 0;
  private unackedLength = 0;
  private unsaved: Array<{ seq: number; update: Uint8Array }> = [];
  /** The text before the first unsaved change. */
  private base: Files = {};
  private serverVector = new Uint8Array();
  private isRoomSaved = true;
  private saveError: string | null = null;
  private isTooLarge = false;
  private hasUnsent = false;
  private isOffline = false;
  private obstacle: "signed-out" | null = null;
  /** The server had just answered a request when the last attempt to connect failed. */
  private isBlocked = false;
  private hasAnswered = false;

  private presence: PresenceActor[] = [];
  private localPresence: LocalPresence;
  private selfActorId: string | null = null;
  private state = NOT_CONNECTED;

  private readonly stashPrefix: string;
  private readonly stashKey: string;
  private stashedAt = 0;
  private offlineTimer?: ReturnType<typeof setTimeout>;
  private unsentTimer?: ReturnType<typeof setTimeout>;
  private resendTimer?: ReturnType<typeof setTimeout>;
  private stashTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: CollabSessionOptions) {
    this.localPresence = options.presence;
    this.stashPrefix = `${STASH_PREFIX}${options.artifactId}:`;
    this.stashKey = `${this.stashPrefix}${Math.random().toString(36).slice(2, 10)}`;
    this.openDoc();
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("pagehide", this.onLeave);
    window.addEventListener("storage", this.onStorage);
    this.connection = new LiveSocket({
      open: options.openSocket,
      isServerReady: this.isServerReady,
      onMessage: this.receive,
      onDown: this.onDown,
    });
    this.publish();
  }

  close(): void {
    this.isClosed = true;
    this.onLeave();
    for (const timer of [this.offlineTimer, this.unsentTimer, this.resendTimer]) clearTimeout(timer);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("pagehide", this.onLeave);
    window.removeEventListener("storage", this.onStorage);
    window.removeEventListener("beforeunload", this.warnBeforeLeaving);
    this.connection.close();
    this.closeDoc();
  }

  getText(path: string): Y.Text | null {
    return this.doc.getMap<Y.Text>("files").get(path) ?? null;
  }

  addFile(path: string): void {
    if (!this.getText(path)) this.doc.getMap<Y.Text>("files").set(path, new Y.Text());
  }

  deleteFile(path: string): void {
    this.doc.getMap<Y.Text>("files").delete(path);
  }

  setPresence(patch: Partial<LocalPresence>): void {
    this.localPresence = { ...this.localPresence, ...patch };
    if (patch.label) this.announceUser();
    this.sendPresence();
  }

  /** Resolves once the server has everything typed so far, or to false when that takes too long. */
  async whenReceived(): Promise<boolean> {
    const wanted = this.changeSeq;
    for (let waited = 0; waited < 5_000; waited += 50) {
      if (this.ackedSeq >= wanted) return this.isReady;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  // -------------------- The document --------------------

  private openDoc(): void {
    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.localPresence = { ...this.localPresence, awarenessClientId: this.doc.clientID };
    this.announceUser();
    this.doc.on("update", this.onUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);
  }

  private closeDoc(): void {
    this.doc.off("update", this.onUpdate);
    this.awareness.off("update", this.onAwarenessUpdate);
    this.awareness.destroy();
    this.doc.destroy();
  }

  private readonly onUpdate = (update: Uint8Array, origin: unknown, _doc: Y.Doc, change: Y.Transaction): void => {
    const before = this.files;
    this.files = this.readFiles(change);
    if (origin !== REMOTE) {
      if (this.savedSeq === this.changeSeq) this.base = before;
      this.unsaved.push({ seq: ++this.changeSeq, update });
      if (this.isReady) {
        // The server cannot use a change without the ones before it.
        if (this.isTooLarge) this.resendTimer ??= setTimeout(this.sendEverything, 1_000);
        else this.sendUpdate(update);
      }
      this.unsentTimer ??= setTimeout(this.onUnsent, UNSENT_AFTER_MS);
      this.stashSoon();
      this.publish();
    }
  };

  /** Reads only what the change touched: turning megabytes into a string on every keystroke is slow. */
  private readFiles(change: Y.Transaction): Files {
    const texts = this.doc.getMap<Y.Text>("files");
    const replaced = change.changed.get(texts as never);
    const files: Files = {};
    texts.forEach((text, path) => {
      const known = lookUp(this.files, path);
      const isSame = known !== undefined && !replaced?.has(path) && !change.changed.has(text as never);
      files[path] = isSame ? known : text.toString();
    });
    return files;
  }

  // -------------------- The connection --------------------

  private readonly onDown = (): void => {
    this.isReady = false;
    this.isBlocked = this.hasAnswered;
    this.hasAnswered = false;
    this.offlineTimer ??= setTimeout(() => {
      this.isOffline = true;
      this.publish();
    }, OFFLINE_AFTER_MS);
    this.publish();
  };

  private readonly isServerReady = async (): Promise<boolean> => {
    const answer = await this.options.probe();
    if (this.isClosed) return false;
    this.obstacle = answer === "signed-out" ? answer : null;
    this.hasAnswered = answer === "ready";
    this.publish();
    if (answer === "trashed") this.options.onArtifactEvent("trashed");
    if (this.hasAnswered && this.isBlocked) this.options.onCatchUp();
    return this.hasAnswered;
  };

  private readonly receive = (message: ServerWsMessage): void => {
    switch (message.type) {
      case "init":
        this.onInit(message);
        break;
      case "yjs_update":
        Y.applyUpdate(this.doc, fromBase64(message.updateBase64), REMOTE);
        break;
      case "yjs_ack":
        this.ackedSeq = message.seq;
        if (this.isRoomSaved) this.onSaved();
        this.onReceived();
        break;
      case "save_state":
        this.isRoomSaved = message.isSaved;
        this.saveError = message.error ?? null;
        // Everything the server had confirmed by now is part of what it saved.
        if (message.isSaved) this.onSaved();
        break;
      case "awareness_update":
        try {
          applyAwarenessUpdate(this.awareness, fromBase64(message.updateBase64), REMOTE);
        } catch {
          // Written by another tab and passed on as it is. All it can cost is that tab's cursor.
        }
        break;
      case "peer_left":
        removeAwarenessStates(this.awareness, [message.awarenessClientId], REMOTE);
        break;
      case "presence_state":
        this.presence = message.presence;
        break;
      case "artifact_event":
        this.options.onArtifactEvent(message.event, message);
        break;
    }
    if (this.ackedSeq < this.sentSeq) this.expectAck();
    this.publish();
  };

  private expectAck(): void {
    this.connection.expectAnswer(ANSWER_MS + this.unackedLength / BYTES_PER_MS);
  }

  private onInit(init: Extract<ServerWsMessage, { type: "init" }>): void {
    const state = fromBase64(init.yjsStateBase64);
    const isFirst = this.epoch === null;
    if (isFirst || this.epoch === init.roomEpoch) {
      this.epoch = init.roomEpoch;
      Y.applyUpdate(this.doc, state, REMOTE);
      if (isFirst) this.recoverStashes();
    } else {
      // Another document, e.g. from a restored backup. It counts as the newer one; unsaved edits are merged into its text.
      const edits = this.savedSeq < this.changeSeq ? { base: this.base, mine: this.files } : null;
      this.closeDoc();
      this.openDoc();
      this.generation++;
      this.epoch = init.roomEpoch;
      this.files = {};
      this.unsaved = [];
      this.savedSeq = this.changeSeq;
      Y.applyUpdate(this.doc, state, REMOTE);
      if (edits) {
        const merged = mergeFiles(edits.base, edits.mine, this.files);
        this.doc.transact(() => replaceFiles(this.doc.getMap<Y.Text>("files"), merged, (content) => new Y.Text(content)));
      }
    }

    this.isReady = true;
    this.obstacle = null;
    this.isBlocked = this.hasAnswered = false;
    this.isOffline = false;
    clearTimeout(this.offlineTimer);
    this.offlineTimer = undefined;
    this.selfActorId = init.selfActorId ?? null;
    this.presence = init.presence;
    this.isRoomSaved = init.isSaved;
    this.saveError = init.error ?? null;

    // If the server crashed, it no longer has what it confirmed but had not saved.
    this.ackedSeq = this.savedSeq;
    this.sentSeq = this.savedSeq;
    this.unackedLength = 0;
    this.serverVector = Y.encodeStateVectorFromUpdate(state) as Uint8Array<ArrayBuffer>;
    if (this.savedSeq < this.changeSeq || hasMoreThan(this.doc, this.serverVector)) this.sendEverything();
    this.sendPresence();
    this.sendAwareness();
    this.options.onCatchUp();
  }

  // -------------------- Sending and saving --------------------

  private readonly sendEverything = (): void => {
    clearTimeout(this.resendTimer);
    this.resendTimer = undefined;
    if (this.isReady) this.sendUpdate(Y.encodeStateAsUpdate(this.doc, this.serverVector));
    this.publish();
  };

  private sendUpdate(update: Uint8Array): void {
    const message: ClientWsMessage = {
      type: "yjs_update",
      roomEpoch: this.epoch!,
      seq: this.changeSeq,
      updateBase64: toBase64(update),
    };
    const data = JSON.stringify(message);
    this.isTooLarge = data.length > MAX_WS_MESSAGE_LENGTH;
    if (this.isTooLarge) return;
    this.connection.send(data);
    this.sentSeq = this.changeSeq;
    this.unackedLength += data.length;
    // Not on every keystroke, or someone who keeps typing would never find out that the connection is dead.
    if (!this.connection.isAnswerDue || data.length > 100_000) this.expectAck();
  }

  private onReceived(): void {
    clearTimeout(this.unsentTimer);
    this.unsentTimer = undefined;
    if (this.ackedSeq < this.changeSeq) {
      this.unsentTimer = setTimeout(this.onUnsent, UNSENT_AFTER_MS);
      return;
    }
    this.unackedLength = 0;
    this.hasUnsent = false;
    window.removeEventListener("beforeunload", this.warnBeforeLeaving);
  }

  private readonly onUnsent = (): void => {
    this.hasUnsent = true;
    window.addEventListener("beforeunload", this.warnBeforeLeaving);
    this.publish();
  };

  private readonly warnBeforeLeaving = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
    event.returnValue = "";
  };

  private onSaved(): void {
    this.savedSeq = this.ackedSeq;
    this.unsaved = this.unsaved.filter(({ seq }) => seq > this.savedSeq);
    this.stashSoon();
  }

  // -------------------- Unsaved edits, kept in the browser --------------------

  /** At once if possible: a tab can be gone the next moment, without a chance to do anything. */
  private stashSoon(): void {
    // Never longer, even if the clock was set back.
    const wait = Math.min(STASH_EVERY_MS, this.stashedAt + STASH_EVERY_MS - Date.now());
    if (wait <= 0) this.stash();
    else this.stashTimer ??= setTimeout(() => this.stash(), wait);
  }

  /** Returns whether everything unsaved is in there now. If not, it stays as it was: some of the text is better than none. */
  private stash(isLeft = false): boolean {
    clearTimeout(this.stashTimer);
    this.stashTimer = undefined;
    this.stashedAt = Date.now();
    try {
      if (this.unsaved.length === 0) {
        localStorage.removeItem(this.stashKey);
        return true;
      }
      const update = Y.mergeUpdates(this.unsaved.map((change) => change.update));
      this.unsaved = [{ seq: this.changeSeq, update }];
      if (update.length > STASH_MAX_BYTES) return false;
      const stash: Stash = { epoch: this.epoch, at: Date.now(), update: toBase64(update), isLeft };
      localStorage.setItem(this.stashKey, JSON.stringify(stash));
      return true;
    } catch {
      // Storage is blocked or full.
      return false;
    }
  }

  private readonly onLeave = (): void => void this.stash(true);

  private readonly onVisibilityChange = (): void => {
    // A phone may end a hidden tab without another word.
    if (document.visibilityState === "hidden") this.stash();
  };

  /** Another tab wrote something. A closing one can do so after the next has opened. */
  private readonly onStorage = ({ key, newValue }: StorageEvent): void => {
    if (this.epoch === null || newValue === null || !key?.startsWith(this.stashPrefix)) return;
    if ((JSON.parse(newValue) as Stash).isLeft) this.recover(key);
  };

  private recoverStashes(): void {
    try {
      const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
      for (const key of keys) if (key.startsWith(STASH_PREFIX)) this.recover(key);
    } catch {
      // Storage is blocked, so there is nothing to bring back.
    }
  }

  /** Takes over what another tab could not send. The document ignores edits it already has. */
  private recover(key: string): void {
    try {
      const { epoch, at, update } = JSON.parse(localStorage.getItem(key)!) as Stash;
      if (key.startsWith(this.stashPrefix) && epoch === this.epoch) {
        Y.applyUpdate(this.doc, fromBase64(update), "recovered");
        if (this.stash()) localStorage.removeItem(key);
      } else if (Date.now() - at > STASH_MAX_AGE_MS) {
        localStorage.removeItem(key);
      }
    } catch {
      // It is unreadable, or another tab was faster.
    }
  }

  // -------------------- Presence --------------------

  private announceUser(): void {
    const { label: name, color } = this.localPresence;
    this.awareness.setLocalStateField("user", { name, color, colorLight: `${color}28` });
  }

  private send(message: ClientWsMessage): void {
    this.connection.send(JSON.stringify(message));
  }

  private sendPresence(): void {
    if (this.isReady) this.send({ type: "presence_update", actor: this.localPresence });
  }

  private sendAwareness(): void {
    if (!this.isReady) return;
    this.send({
      type: "awareness_update",
      updateBase64: toBase64(encodeAwarenessUpdate(this.awareness, [this.doc.clientID])),
    });
  }

  private readonly onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ): void => {
    if (origin !== REMOTE && [...added, ...updated, ...removed].includes(this.doc.clientID)) this.sendAwareness();
  };

  // -------------------- What the page shows --------------------

  private findTrouble(): CollabTrouble | null {
    if (this.obstacle) return { kind: this.obstacle };
    if (this.isOffline) return { kind: this.isBlocked ? "blocked" : "offline" };
    if (this.isTooLarge) return { kind: "too-large" };
    return this.saveError ? { kind: "not-saved", reason: this.saveError } : null;
  }

  private publish(): void {
    const trouble = this.findTrouble();
    const next: CollabState = {
      isConnected: this.isReady,
      files: this.epoch === null ? null : this.files,
      generation: this.generation,
      awareness: this.awareness,
      presence: this.presence,
      selfActorId: this.selfActorId,
      hasUnsaved: !this.isRoomSaved || this.savedSeq < this.changeSeq,
      hasUnsent: this.hasUnsent,
      trouble: JSON.stringify(trouble) === JSON.stringify(this.state.trouble) ? this.state.trouble : trouble,
    };
    if ((Object.keys(next) as Array<keyof CollabState>).every((key) => next[key] === this.state[key])) return;
    this.state = next;
    this.options.onState(next);
  }
}
