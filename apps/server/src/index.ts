import { randomBytes } from "node:crypto";
import type { ServerWebSocket } from "bun";
import { ATELIER_VERSION, MAX_WS_MESSAGE_LENGTH, type WorkspaceWsMessage } from "@atelier/shared";
import { loadConfig, type AtelierConfig } from "./config.js";
import { createAtelierApp } from "./app.js";
import { backupBeforeUpgrade } from "./backup/scheduler.js";
import { holdDataFolder, startProblem } from "./start.js";
import { isOriginAllowed, isRawRequestAuthenticated } from "./auth/auth.js";
import type { WsClient } from "./collab/rooms.js";

interface WsData {
  clientId: string;
  /** Null for the library, which is only told that something changed. */
  artifactId: string | null;
  wsClient?: WsClient;
}

const WORKSPACE_TOPIC = "workspace";
/** With more than this waiting for its network, a tab gets the latest document later instead of every step now. */
const BEHIND_BYTES = 1024 * 1024;
const GOODBYE_MS = 200;
const encode = (message: WorkspaceWsMessage) => JSON.stringify(message);

/** Runs one step of the start. If it fails, the log gets the reason in a line, and Atelier ends. */
function step<T>(run: () => T, settings: AtelierConfig | null = config): T {
  try {
    return run();
  } catch (err) {
    const problem = startProblem(err, settings);
    console.error(problem ? `[atelier] could not start: ${problem}` : err);
    process.exit(1);
  }
}

const config: AtelierConfig = step(() => loadConfig(), null);

let close = async () => {};
let closing: Promise<void> | undefined;
// Before anything else, so that nothing stays behind either when it is stopped while it starts.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    // Ctrl+C can arrive twice, and both have to wait until everything is saved.
    await (closing ??= close());
    process.exit(0);
  });
}

step(() => holdDataFolder(config.dataDir));
await backupBeforeUpgrade(config);
const ctx = step(() => createAtelierApp(config));

const server = step(() =>
  Bun.serve<WsData>({
    hostname: config.host,
    port: config.port,
    // Bun's default of 10 s would cut off a slow upload or a build. This is the most it allows.
    idleTimeout: 255,
    // `app.ts` has the limit, and says so.
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    fetch(req, bunServer) {
      const url = new URL(req.url);
      // `/ws` or `/ws/artifact` for one artifact, `/ws/workspace` for the library. Tabs add an id of their own to the path.
      const [, root, channel] = url.pathname.split("/");
      if (root === "ws") {
        const isWorkspace = channel === "workspace";
        const origin = req.headers.get("origin");
        if (origin && !isOriginAllowed(origin, config, req.headers.get("host"))) {
          return new Response("Cross-origin WebSocket forbidden", { status: 403 });
        }
        if (!isRawRequestAuthenticated(req, config)) {
          return new Response("Authentication required", { status: 401 });
        }
        let artifactId: string | null = null;
        if (!isWorkspace) {
          const idOrSlug = url.searchParams.get("artifactId");
          if (!idOrSlug) {
            return new Response("Missing artifactId", { status: 400 });
          }
          const row = ctx.repo.findArtifactRow(idOrSlug);
          if (!row) {
            return new Response("Artifact not found", { status: 404 });
          }
          artifactId = row.id;
        }
        const upgraded = bunServer.upgrade(req, {
          data: { clientId: `ws_${randomBytes(6).toString("hex")}`, artifactId },
        });
        if (upgraded) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      // Watchers stay connected without a word, and a backup answers when it is done.
      if (/^\/api\/(artifacts\/.+\/(wait|events)|backups)$/.test(url.pathname)) bunServer.timeout(req, 0);
      return ctx.app.fetch(req);
    },
    websocket: {
      maxPayloadLength: MAX_WS_MESSAGE_LENGTH,
      // Past its limit Bun drops messages without telling anyone, so this one is out of reach.
      backpressureLimit: 1024 ** 3,
      open(ws: ServerWebSocket<WsData>) {
        if (ws.data.artifactId === null) {
          ws.subscribe(WORKSPACE_TOPIC);
          return;
        }
        const client: WsClient = {
          id: ws.data.clientId,
          artifactId: ws.data.artifactId,
          send: (data) => void ws.send(data),
          isBehind: () => ws.getBufferedAmount() > BEHIND_BYTES,
          close: () => ws.close(),
        };
        ws.data.wsClient = client;
        const joined = ctx.collab.join(client);
        if (!joined) {
          ws.close(4404, "Artifact not found");
        }
      },
      message(ws: ServerWebSocket<WsData>, raw: string | Buffer) {
        if (ws.data.artifactId === null) {
          // A library page only ever sends pings, to check that the connection survived a sleep.
          ws.send(encode({ type: "pong" }));
          return;
        }
        if (!ws.data.wsClient) return;
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        ctx.collab.handleClientMessage(ws.data.wsClient, text);
      },
      drain(ws: ServerWebSocket<WsData>) {
        if (ws.data.wsClient) ctx.collab.catchUp(ws.data.wsClient);
      },
      close(ws: ServerWebSocket<WsData>) {
        if (ws.data.wsClient) {
          ctx.collab.leave(ws.data.wsClient);
        }
      },
    },
  })
);

close = async () => {
  ctx.events.close();
  // Browsers keep their connections, so this only waits as long as the answers to agents take to get out.
  await Promise.race([server.stop(), Bun.sleep(GOODBYE_MS)]);
  ctx.close();
};
ctx.backups.start();
ctx.repo.searchIndex.start();
ctx.events.onWorkspaceChange(() => server.publish(WORKSPACE_TOPIC, encode({ type: "changed" })));

console.log(
  `[navuln-atelier] v${ATELIER_VERSION} listening on http://${server.hostname}:${server.port} (mode=${config.mode}, mcp=${config.publicUrl}/mcp)`
);
