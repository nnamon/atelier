import { randomBytes } from "node:crypto";
import type { ServerWebSocket } from "bun";
import { ATELIER_VERSION } from "@atelier/shared";
import { loadConfig } from "./config.js";
import { createAtelierApp } from "./app.js";
import { isOriginAllowed, isRawRequestAuthenticated } from "./auth/auth.js";
import type { WsClient } from "./collab/rooms.js";

interface WsData {
  clientId: string;
  artifactId: string;
  wsClient?: WsClient;
}

const config = loadConfig();
const ctx = createAtelierApp(config);

ctx.backups.start();

const server = Bun.serve<WsData>({
  hostname: config.host,
  port: config.port,
  fetch(req, bunServer) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const origin = req.headers.get("origin");
      if (origin && !isOriginAllowed(origin, config, req.headers.get("host"))) {
        return new Response("Cross-origin WebSocket forbidden", { status: 403 });
      }
      if (!isRawRequestAuthenticated(req, config)) {
        return new Response("Authentication required", { status: 401 });
      }
      const idOrSlug = url.searchParams.get("artifactId");
      if (!idOrSlug) {
        return new Response("Missing artifactId", { status: 400 });
      }
      const row = ctx.repo.findArtifactRow(idOrSlug);
      if (!row) {
        return new Response("Artifact not found", { status: 404 });
      }
      const upgraded = bunServer.upgrade(req, {
        data: {
          clientId: `ws_${randomBytes(6).toString("hex")}`,
          artifactId: row.id,
        },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }
    // Disable Bun's 10s idle timeout for long-lived SSE & /wait agent watcher subscriptions
    if (
      url.pathname === "/api/stream" ||
      (url.pathname.startsWith("/api/artifacts/") &&
        (url.pathname.endsWith("/wait") || url.pathname.endsWith("/events")))
    ) {
      bunServer.timeout(req, 0);
    }
    return ctx.app.fetch(req);
  },
  websocket: {
    open(ws: ServerWebSocket<WsData>) {
      const client: WsClient = {
        id: ws.data.clientId,
        artifactId: ws.data.artifactId,
        send(data: string) {
          ws.send(data);
        },
      };
      ws.data.wsClient = client;
      const joined = ctx.collab.join(client);
      if (!joined) {
        ws.close(4404, "Artifact not found");
      }
    },
    message(ws: ServerWebSocket<WsData>, raw: string | Buffer) {
      if (!ws.data.wsClient) return;
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      ctx.collab.handleClientMessage(ws.data.wsClient, text);
    },
    close(ws: ServerWebSocket<WsData>) {
      if (ws.data.wsClient) {
        ctx.collab.leave(ws.data.wsClient);
      }
    },
  },
});

console.log(
  `[navuln-atelier] v${ATELIER_VERSION} listening on http://${server.hostname}:${server.port} (mode=${config.mode}, mcp=${config.publicUrl}/mcp)`
);

const shutdown = () => {
  server.stop();
  ctx.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
