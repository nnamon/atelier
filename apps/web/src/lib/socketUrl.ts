import { getOrCreateSessionActor } from "./actor.js";

/**
 * Each tab connects to a path of its own; the server ignores the tab id at its end. After every failed connection Firefox
 * makes the path wait longer, up to a minute. Tabs sharing one would hold each other up after a restart or a sleep.
 */
export function socketUrl(channel: "artifact" | "workspace", query = ""): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/ws/${channel}/${getOrCreateSessionActor().sessionId}${query}`;
}
