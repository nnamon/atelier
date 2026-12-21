import { useEffect, useRef, useState, useCallback } from "react";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import type { ClientWsMessage, PresenceActor, ServerWsMessage } from "@atelier/shared";
import { getOrCreateSessionActor } from "./actor.js";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface UseCollabOptions {
  artifactId: string | null;
  enabled: boolean;
  onFilesChange: (files: Record<string, string>) => void;
  onArtifactEvent: (
    event: Extract<ServerWsMessage, { type: "artifact_event" }>["event"],
    version?: number
  ) => void;
  onServerSync?: (latestVersion: number) => void;
}

export function useCollabRoom(opts: UseCollabOptions) {
  const [connected, setConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [docGeneration, setDocGeneration] = useState(0);
  const [presence, setPresence] = useState<PresenceActor[]>([]);
  const [selfActorId, setSelfActorId] = useState<string | null>(null);
  const [awarenessState, setAwarenessState] = useState<Awareness | null>(null);
  const [actorLabel, setActorLabel] = useState(() => getOrCreateSessionActor().label);

  const docRef = useRef<Y.Doc | null>(null);
  const awarenessRef = useRef<Awareness | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const roomEpochRef = useRef<string | null>(null);
  const actorRef = useRef(getOrCreateSessionActor());
  const localPresenceRef = useRef<Omit<PresenceActor, "updatedAt" | "actorType">>({
    actorId: actorRef.current.sessionId,
    label: actorRef.current.label,
    color: actorRef.current.color,
    activeView: "canvas",
  });
  const callbacksRef = useRef(opts);
  callbacksRef.current = opts;

  const extractFiles = useCallback((doc: Y.Doc): Record<string, string> => {
    const map = doc.getMap<Y.Text>("files");
    const out: Record<string, string> = {};
    map.forEach((yt, key) => {
      out[key] = yt.toString();
    });
    return out;
  }, []);

  const flushPresenceNow = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const msg: ClientWsMessage = {
      type: "presence_update",
      actor: localPresenceRef.current,
    };
    ws.send(JSON.stringify(msg));
  }, []);

  useEffect(() => {
    if (!opts.artifactId || !opts.enabled) {
      setSynced(false);
      setConnected(false);
      setAwarenessState(null);
      roomEpochRef.current = null;
      return;
    }

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pongTimer: ReturnType<typeof setTimeout> | null = null;
    let hasLocalUnsyncedEdits = false;
    let pendingLocalUpdates: Uint8Array[] = [];

    let currentDoc: Y.Doc | null = null;
    let currentAwareness: Awareness | null = null;
    let detachDocListeners: (() => void) | null = null;

    const pushLocalAwareness = (ws: WebSocket | null, aw: Awareness | null, d: Y.Doc | null) => {
      if (!ws || ws.readyState !== WebSocket.OPEN || !aw || !d) return;
      const encodedAw = encodeAwarenessUpdate(aw, [d.clientID]);
      ws.send(
        JSON.stringify({
          type: "awareness_update",
          updateBase64: toBase64(encodedAw),
        } satisfies ClientWsMessage)
      );
    };

    const createFreshDocAndAwareness = () => {
      detachDocListeners?.();
      currentAwareness?.destroy();
      currentDoc?.destroy();

      const doc = new Y.Doc();
      const awareness = new Awareness(doc);
      awareness.setLocalStateField("user", {
        name: actorRef.current.label,
        color: actorRef.current.color,
        colorLight: actorRef.current.color + "28",
      });

      localPresenceRef.current = {
        ...localPresenceRef.current,
        awarenessClientId: doc.clientID,
      };

      const onUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin !== "remote") {
          const ws = wsRef.current;
          const epoch = roomEpochRef.current;
          if (ws && ws.readyState === WebSocket.OPEN && epoch) {
            const msg: ClientWsMessage = {
              type: "yjs_update",
              roomEpoch: epoch,
              updateBase64: toBase64(update),
            };
            ws.send(JSON.stringify(msg));
          } else if (epoch) {
            // Queue genuine offline edits ONLY for the same epoch
            hasLocalUnsyncedEdits = true;
            pendingLocalUpdates.push(update);
          }
        }
        const next = extractFiles(doc);
        if (Object.keys(next).length > 0) {
          callbacksRef.current.onFilesChange(next);
        }
      };

      const onAwarenessUpdate = (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        if (origin === "remote") return;
        const changedClients = [...changes.added, ...changes.updated, ...changes.removed];
        if (!changedClients.includes(doc.clientID)) return;
        pushLocalAwareness(wsRef.current, awareness, doc);
      };

      doc.on("update", onUpdate);
      awareness.on("update", onAwarenessUpdate);

      detachDocListeners = () => {
        doc.off("update", onUpdate);
        awareness.off("update", onAwarenessUpdate);
      };

      currentDoc = doc;
      currentAwareness = awareness;
      docRef.current = doc;
      awarenessRef.current = awareness;
      setAwarenessState(awareness);
      return { doc, awareness };
    };

    createFreshDocAndAwareness();
    roomEpochRef.current = null;
    setSynced(false);

    function connect() {
      if (closed || !opts.artifactId) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pongTimer) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }

      const prev = wsRef.current;
      if (prev && (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING)) {
        try {
          prev.close();
        } catch {
          // ignore
        }
      }

      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${proto}//${location.host}/ws?artifactId=${encodeURIComponent(opts.artifactId)}`
      );
      wsRef.current = ws;

      ws.onopen = () => {
        if (closed || wsRef.current !== ws) return;
        setConnected(true);
        flushPresenceNow();
        pushLocalAwareness(ws, currentAwareness, currentDoc);
        // NOTE: NEVER push Y.encodeStateAsUpdate(doc) on onopen!
        // Always wait for server `init` and verify `roomEpoch` first so sleeping tabs
        // can NEVER overwrite newer server revisions with a stale Y.Doc!
      };

      ws.onmessage = (ev) => {
        if (closed || wsRef.current !== ws) return;
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === "pong") {
          if (pongTimer) {
            clearTimeout(pongTimer);
            pongTimer = null;
          }
          return;
        }

        if (msg.type === "init") {
          const prevEpoch = roomEpochRef.current;
          const epochChanged = prevEpoch !== null && prevEpoch !== msg.roomEpoch;

          if (epochChanged || !currentDoc) {
            // Server room was evicted or restarted -> discard stale local Y.Doc completely
            // and rehydrate fresh from server's authoritative state (zero cross-epoch rollback!)
            hasLocalUnsyncedEdits = false;
            pendingLocalUpdates = [];
            createFreshDocAndAwareness();
          }

          roomEpochRef.current = msg.roomEpoch;
          const doc = currentDoc!;
          Y.applyUpdate(doc, fromBase64(msg.yjsStateBase64), "remote");

          // If this was a transient reconnect to the SAME room epoch and the user genuinely
          // typed offline, flush only those pending local deltas now.
          if (!epochChanged && hasLocalUnsyncedEdits && pendingLocalUpdates.length > 0) {
            const merged = Y.mergeUpdates(pendingLocalUpdates);
            hasLocalUnsyncedEdits = false;
            pendingLocalUpdates = [];
            ws.send(
              JSON.stringify({
                type: "yjs_update",
                roomEpoch: msg.roomEpoch,
                updateBase64: toBase64(merged),
              } satisfies ClientWsMessage)
            );
          } else {
            hasLocalUnsyncedEdits = false;
            pendingLocalUpdates = [];
          }

          if (msg.selfActorId) setSelfActorId(msg.selfActorId);
          setPresence(msg.presence);
          setSynced(true);
          if (epochChanged) {
            setDocGeneration((g) => g + 1);
            flushPresenceNow();
            pushLocalAwareness(ws, currentAwareness, currentDoc);
          }

          const hydrated = extractFiles(doc);
          if (Object.keys(hydrated).length > 0) {
            callbacksRef.current.onFilesChange(hydrated);
          }
          callbacksRef.current.onServerSync?.(msg.latestVersion);
          return;
        }

        if (msg.type === "yjs_update") {
          if (currentDoc) {
            Y.applyUpdate(currentDoc, fromBase64(msg.updateBase64), "remote");
          }
          return;
        }

        if (msg.type === "awareness_update") {
          try {
            if (currentAwareness) {
              applyAwarenessUpdate(currentAwareness, fromBase64(msg.updateBase64), "remote");
            }
          } catch {
            // ignore malformed awareness frames
          }
          return;
        }

        if (msg.type === "peer_left") {
          try {
            if (currentAwareness) {
              removeAwarenessStates(currentAwareness, [msg.awarenessClientId], "remote");
            }
          } catch {
            // ignore
          }
          return;
        }

        if (msg.type === "presence_state") {
          setPresence(msg.presence);
          return;
        }

        if (msg.type === "artifact_event") {
          callbacksRef.current.onArtifactEvent(msg.event, msg.version);
        }
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        setConnected(false);
        if (pongTimer) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        if (!closed) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    }

    // Mobile Safari / tab-sleep resilience: verify socket liveness & refresh immediately on foreground!
    const handleResume = () => {
      if (closed || document.visibilityState === "hidden") return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        connect();
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping" } satisfies ClientWsMessage));
          if (pongTimer) clearTimeout(pongTimer);
          pongTimer = setTimeout(() => {
            // Socket went silently dead while phone slept -> force immediate clean reconnect
            if (!closed && wsRef.current === ws) {
              try {
                ws.close();
              } catch {
                // ignore
              }
              connect();
            }
          }, 2500);
        } catch {
          connect();
        }
      }
      callbacksRef.current.onServerSync?.(-1);
    };

    document.addEventListener("visibilitychange", handleResume);
    window.addEventListener("pageshow", handleResume);
    window.addEventListener("online", handleResume);

    connect();

    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", handleResume);
      window.removeEventListener("pageshow", handleResume);
      window.removeEventListener("online", handleResume);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pongTimer) clearTimeout(pongTimer);
      detachDocListeners?.();
      wsRef.current?.close();
      wsRef.current = null;
      currentAwareness?.destroy();
      awarenessRef.current = null;
      currentDoc?.destroy();
      docRef.current = null;
      roomEpochRef.current = null;
      setConnected(false);
      setSynced(false);
      setAwarenessState(null);
    };
  }, [opts.artifactId, opts.enabled, extractFiles, flushPresenceNow]);

  // Partial merge: never wipes activeView / activeFile / slideIndex on pointer moves!
  const sendPresence = useCallback(
    (patch: Partial<Omit<PresenceActor, "actorId" | "actorType" | "updatedAt">>) => {
      if (patch.label) {
        actorRef.current.label = patch.label;
        localStorage.setItem("atelier_actor_name", patch.label);
        setActorLabel(patch.label);
        awarenessRef.current?.setLocalStateField("user", {
          name: patch.label,
          color: actorRef.current.color,
          colorLight: actorRef.current.color + "28",
        });
      }
      localPresenceRef.current = {
        ...localPresenceRef.current,
        ...patch,
      };
      flushPresenceNow();
    },
    [flushPresenceNow]
  );

  // Pure read-only accessor (re-evaluates cleanly when synced or docGeneration advances on epoch reset)
  const getYText = useCallback(
    (filePath: string): Y.Text | null => {
      if (!synced || !docRef.current) return null;
      const filesMap = docRef.current.getMap<Y.Text>("files");
      return filesMap.get(filePath) ?? null;
    },
    [synced, docGeneration]
  );

  const addVirtualFile = useCallback((filePath: string, initialContent = "") => {
    const doc = docRef.current;
    if (!doc) return;
    const filesMap = doc.getMap<Y.Text>("files");
    if (!filesMap.has(filePath)) {
      doc.transact(() => {
        const yt = new Y.Text();
        if (initialContent) yt.insert(0, initialContent);
        filesMap.set(filePath, yt);
      }, "local");
    }
  }, []);

  const deleteVirtualFile = useCallback((filePath: string) => {
    const doc = docRef.current;
    if (!doc) return;
    const filesMap = doc.getMap<Y.Text>("files");
    if (filesMap.has(filePath)) {
      doc.transact(() => {
        filesMap.delete(filePath);
      }, "local");
    }
  }, []);

  return {
    connected,
    synced,
    presence,
    selfActorId,
    awareness: awarenessState,
    localActorLabel: actorLabel,
    localColor: actorRef.current.color,
    getYText,
    sendPresence,
    addVirtualFile,
    deleteVirtualFile,
  };
}
