import { useCallback, useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import { getOrCreateSessionActor, rememberActorName } from "./actor.js";
import { api, ApiError, isTemporary } from "./api.js";
import { CollabSession, NOT_CONNECTED, type CollabSessionOptions, type LocalPresence } from "./collabSession.js";
import { socketUrl } from "./socketUrl.js";

interface UseCollabOptions extends Pick<CollabSessionOptions, "onArtifactEvent" | "onConnected"> {
  /** Null while there is nothing to edit. */
  artifactId: string | null;
}

async function probe(artifactId: string): ReturnType<CollabSessionOptions["probe"]> {
  try {
    await api.getExcerpt(artifactId);
    return "ready";
  } catch (err) {
    if (isTemporary(err)) return "unreachable";
    const status = err instanceof ApiError ? err.status : null;
    return status === 401 ? "signed-out" : status === 404 ? "trashed" : "ready";
  }
}

/** Live editing for the artifact on screen. */
export function useCollabRoom(options: UseCollabOptions) {
  const { artifactId } = options;
  const [actor] = useState(getOrCreateSessionActor);
  const [label, setLabel] = useState(actor.label);
  const [opened, setOpened] = useState({ artifactId, state: NOT_CONNECTED });
  // After a switch to another artifact, what is here still belongs to the one before.
  const state = opened.artifactId === artifactId ? opened.state : NOT_CONNECTED;
  const session = useRef<CollabSession | null>(null);
  const presence = useRef<LocalPresence>({
    actorId: actor.sessionId,
    label: actor.label,
    color: actor.color,
    activeView: "canvas",
  });
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (!artifactId) return;
    const own = new CollabSession({
      artifactId,
      presence: presence.current,
      openSocket: () => new WebSocket(socketUrl("artifact", `?artifactId=${encodeURIComponent(artifactId)}`)),
      onState: (next) => setOpened({ artifactId, state: next }),
      onArtifactEvent: (event) => latest.current.onArtifactEvent(event),
      onConnected: () => latest.current.onConnected(),
      probe: () => probe(artifactId),
    });
    session.current = own;
    return () => {
      session.current = null;
      own.close();
      setOpened({ artifactId, state: NOT_CONNECTED });
    };
  }, [artifactId]);

  /** Changes what others see of this tab. What is left out stays as it is. */
  const sendPresence = useCallback((patch: Partial<LocalPresence>) => {
    if (patch.label) {
      rememberActorName(patch.label);
      setLabel(patch.label);
    }
    presence.current = { ...presence.current, ...patch };
    session.current?.setPresence(patch);
  }, []);

  const isSynced = state.files !== null;
  const getYText = useCallback(
    (path: string): Y.Text | null => (isSynced ? (session.current?.getText(path) ?? null) : null),
    [isSynced, state.generation]
  );

  return {
    ...state,
    isSynced,
    localActorLabel: label,
    localColor: actor.color,
    getYText,
    sendPresence,
    addFile: useCallback((path: string) => session.current?.addFile(path), []),
    deleteFile: useCallback((path: string) => session.current?.deleteFile(path), []),
    whenReceived: useCallback(async () => (await session.current?.whenReceived()) ?? false, []),
  };
}
