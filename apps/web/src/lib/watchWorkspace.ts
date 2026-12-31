import type { WorkspaceWsMessage } from "@atelier/shared";
import { socketUrl } from "./socketUrl.js";

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const PONG_TIMEOUT_MS = 3_000;

/**
 * Calls `onChange` when something in the library changes, and after every reconnect, because changes may have been missed.
 * Returns a function that stops it.
 *
 * This has to be a WebSocket. Over plain HTTP a browser opens at most 6 connections to a site, shared by all its tabs, and
 * an EventSource keeps one for as long as its tab is open. With 6 tabs nothing else could load.
 */
export function watchWorkspace(onChange: () => void): () => void {
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let hasOpened = false;

  const connect = () => {
    clearTimeout(retryTimer);
    clearTimeout(pongTimer);
    const old = socket;
    const next = new WebSocket(socketUrl("workspace"));
    socket = next;
    old?.close();
    next.onopen = () => {
      if (socket !== next) return;
      clearTimeout(pongTimer);
      failures = 0;
      if (hasOpened) onChange();
      hasOpened = true;
    };
    next.onmessage = (event) => {
      if (socket !== next) return;
      clearTimeout(pongTimer);
      if ((JSON.parse(String(event.data)) as WorkspaceWsMessage).type === "changed") onChange();
    };
    next.onclose = () => {
      if (socket !== next) return;
      retryTimer = setTimeout(connect, Math.min(FIRST_RETRY_MS * 2 ** failures++, MAX_RETRY_MS));
    };
  };

  // A connection can die unnoticed while the tab or the computer sleeps, so check it on return.
  const onReturn = () => {
    if (!socket || document.visibilityState === "hidden") return;
    if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      connect();
      return;
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
    clearTimeout(pongTimer);
    pongTimer = setTimeout(connect, PONG_TIMEOUT_MS);
  };

  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("pageshow", onReturn);
  window.addEventListener("online", onReturn);
  connect();

  return () => {
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("pageshow", onReturn);
    window.removeEventListener("online", onReturn);
    clearTimeout(retryTimer);
    clearTimeout(pongTimer);
    const last = socket;
    socket = null;
    last?.close();
  };
}
