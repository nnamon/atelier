import type { WorkspaceWsMessage } from "@atelier/shared";
import { api } from "./api.js";
import { LiveSocket } from "./liveSocket.js";
import { socketUrl } from "./socketUrl.js";

/** Some proxies let no WebSocket through. Then the library is asked for this often. */
const ASK_EVERY_MS = 15_000;

/**
 * Calls `onChange` when something in the library changes, and after every reconnect, because changes may have been missed.
 * Without a connection it does so every now and then, as long as the server can be reached. Returns a function that stops it.
 *
 * This has to be a WebSocket. Over plain HTTP a browser opens at most 6 connections to a site, shared by all its tabs, and
 * an EventSource keeps one for as long as its tab is open. With 6 tabs nothing else could load.
 */
export function watchWorkspace(onChange: () => void): () => void {
  let hasOpened = false;
  let askedAt = Date.now();
  const connection = new LiveSocket<WorkspaceWsMessage>({
    open: () => new WebSocket(socketUrl("workspace")),
    isServerReady: async () => {
      const isReady = await api.health().then(() => true, () => false);
      if (isReady && Math.abs(Date.now() - askedAt) > ASK_EVERY_MS) {
        askedAt = Date.now();
        onChange();
      }
      return isReady;
    },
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
