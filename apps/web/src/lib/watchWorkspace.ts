import type { WorkspaceWsMessage } from "@atelier/shared";
import { api } from "./api.js";
import { LiveSocket } from "./liveSocket.js";
import { socketUrl } from "./socketUrl.js";

/**
 * Calls `onChange` when something in the library changes, and after every reconnect, because changes may have been missed.
 * Returns a function that stops it.
 *
 * This has to be a WebSocket. Over plain HTTP a browser opens at most 6 connections to a site, shared by all its tabs, and
 * an EventSource keeps one for as long as its tab is open. With 6 tabs nothing else could load.
 */
export function watchWorkspace(onChange: () => void): () => void {
  let hasOpened = false;
  const connection = new LiveSocket<WorkspaceWsMessage>({
    open: () => new WebSocket(socketUrl("workspace")),
    isServerReady: () => api.health().then(() => true, () => false),
    onOpen: () => {
      if (hasOpened) onChange();
      hasOpened = true;
    },
    onMessage: (message) => {
      if (message.type === "changed") onChange();
    },
  });
  return () => connection.close();
}
