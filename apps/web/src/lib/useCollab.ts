import { useEffect, useRef, useState, useCallback } from "react";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import type { ClientWsMessage, PresenceActor, ServerWsMessage } from "@atelier/shared";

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

const CURSOR_PALETTE = ["#0284C7", "#9333EA", "#D97706", "#E11D48", "#0D9488", "#2563EB"];

function getSessionActor(): { sessionId: string; label: string; color: string } {
  const sidKey = "atelier_tab_session_id";
  let sessionId = sessionStorage.getItem(sidKey);
  if (!sessionId) {
    sessionId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID().slice(0, 12)
        : Math.random().toString(36).slice(2, 12);
    sessionStorage.setItem(sidKey, sessionId);
  }
  const colorIdx =
    sessionId.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % CURSOR_PALETTE.length;
  const label = localStorage.getItem("atelier_actor_name") || "You";
  return { sessionId, label, color: CURSOR_PALETTE[colorIdx]! };
}

export interface UseCollabOptions {
  artifactId: string | null;
  enabled: boolean;
  onFilesChange: (files: Record<string, string>) => void;
  onArtifactEvent: (
    event: Extract<ServerWsMessage, { type: "artifact_event" }>["event"],
    version?: number
  ) => void;
}

export function useCollabRoom(opts: UseCollabOptions) {
  const [connected, setConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [presence, setPresence] = useState<PresenceActor[]>([]);
  const [awarenessState, setAwarenessState] = useState<Awareness | null>(null);
  const [actorLabel, setActorLabel] = useState(() => getSessionActor().label);

  const docRef = useRef<Y.Doc | null>(null);
  const awarenessRef = useRef<Awareness | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const actorRef = useRef(getSessionActor());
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
      return;
    }

    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalStateField("user", {
      name: actorRef.current.label,
      color: actorRef.current.color,
      colorLight: actorRef.current.color + "28",
    });

    docRef.current = doc;
    awarenessRef.current = awareness;
    setAwarenessState(awareness);
    setSynced(false);

    let closed = false;
    let hasSyncedOnce = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          const msg: ClientWsMessage = {
            type: "yjs_update",
            updateBase64: toBase64(update),
          };
          ws.send(JSON.stringify(msg));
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
      if (changedClients.length === 0) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const encoded = encodeAwarenessUpdate(awareness, changedClients);
        const msg: ClientWsMessage = {
          type: "awareness_update",
          updateBase64: toBase64(encoded),
        };
        ws.send(JSON.stringify(msg));
      }
    };

    doc.on("update", onUpdate);
    awareness.on("update", onAwarenessUpdate);

    function connect() {
      if (closed || !opts.artifactId) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${proto}//${location.host}/ws?artifactId=${encodeURIComponent(opts.artifactId)}`
      );
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        flushPresenceNow();
        // Push local awareness state so remote peers immediately see our cursor
        const encodedAw = encodeAwarenessUpdate(awareness, [doc.clientID]);
        ws.send(
          JSON.stringify({
            type: "awareness_update",
            updateBase64: toBase64(encodedAw),
          } satisfies ClientWsMessage)
        );
        // Reconcile any offline edits on reconnect
        if (hasSyncedOnce) {
          const localState = Y.encodeStateAsUpdate(doc);
          ws.send(
            JSON.stringify({
              type: "yjs_update",
              updateBase64: toBase64(localState),
            } satisfies ClientWsMessage)
          );
        }
      };

      ws.onmessage = (ev) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === "init") {
          Y.applyUpdate(doc, fromBase64(msg.yjsStateBase64), "remote");
          setPresence(msg.presence);
          hasSyncedOnce = true;
          setSynced(true);
          const hydrated = extractFiles(doc);
          if (Object.keys(hydrated).length > 0) {
            callbacksRef.current.onFilesChange(hydrated);
          }
          return;
        }

        if (msg.type === "yjs_update") {
          Y.applyUpdate(doc, fromBase64(msg.updateBase64), "remote");
          return;
        }

        if (msg.type === "awareness_update") {
          try {
            applyAwarenessUpdate(awareness, fromBase64(msg.updateBase64), "remote");
          } catch {
            // ignore malformed awareness frames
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
        setConnected(false);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    }

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      doc.off("update", onUpdate);
      awareness.off("update", onAwarenessUpdate);
      wsRef.current?.close();
      wsRef.current = null;
      awareness.destroy();
      awarenessRef.current = null;
      doc.destroy();
      docRef.current = null;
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

  // Pure read-only accessor (NEVER mutates Y.Map during React render!)
  const getYText = useCallback(
    (filePath: string): Y.Text | null => {
      if (!synced || !docRef.current) return null;
      const filesMap = docRef.current.getMap<Y.Text>("files");
      return filesMap.get(filePath) ?? null;
    },
    [synced]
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
    awareness: awarenessState,
    localActorLabel: actorLabel,
    localColor: actorRef.current.color,
    getYText,
    sendPresence,
    addVirtualFile,
    deleteVirtualFile,
  };
}
