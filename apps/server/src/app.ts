import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AtelierConfig } from "./config.js";
import { openDatabase } from "./db/database.js";
import { AtelierRepository } from "./db/repository.js";
import { CollabHub } from "./collab/rooms.js";
import { ArtifactEventBus } from "./collab/events.js";
import { isOriginAllowed } from "./auth/auth.js";
import { createApiRouter } from "./routes/api.js";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".wasm": "application/wasm",
};

export interface AtelierAppContext {
  app: Hono;
  repo: AtelierRepository;
  collab: CollabHub;
  events: ArtifactEventBus;
  config: AtelierConfig;
  close(): void;
}

export function createAtelierApp(config: AtelierConfig): AtelierAppContext {
  const db = openDatabase(config.dbPath);
  const repo = new AtelierRepository(db, config.blobsDir, config.maxAssetBytes);
  const collab = new CollabHub(repo);
  const events = new ArtifactEventBus();

  const app = new Hono();

  // Baseline security headers (Referrer-Policy prevents leaking /s/:slug or /blob/:token URLs to CDNs)
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });

  // Strict origin-checked CORS (never reflects arbitrary origins with credentials)
  app.use(
    "/api/*",
    cors({
      origin: (origin, c) => {
        if (!origin) return "";
        return isOriginAllowed(origin, config, c.req.header("host")) ? origin : "";
      },
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
      credentials: true,
    })
  );

  // Mount REST, Public Share, Binary Blob Asset, and MCP routes
  app.route("/", createApiRouter(repo, collab, config, events));

  // Serve built React SPA and Vite `/assets/*` bundles cleanly
  const distRoot = resolve(config.webDistDir);
  const distPrefix = distRoot.endsWith(sep) ? distRoot : distRoot + sep;

  app.get("*", (c) => {
    const reqPath = new URL(c.req.url).pathname;
    if (reqPath.startsWith("/api/") || reqPath === "/mcp" || reqPath.startsWith("/blob/")) {
      return c.json({ error: "Not found" }, 404);
    }

    if (!existsSync(distRoot)) {
      return c.html(
        `<!doctype html><html><body style="font-family:ui-monospace,monospace;padding:24px;">Navuln Atelier API running. Build web UI with <code>bun run build</code> or run <code>bun run dev</code>.</body></html>`,
        200
      );
    }

    const safeRel = reqPath.replace(/^\/+/, "");
    if (safeRel) {
      const candidate = resolve(distRoot, safeRel);
      if (
        candidate.startsWith(distPrefix) &&
        existsSync(candidate) &&
        statSync(candidate).isFile()
      ) {
        const ext = extname(candidate).toLowerCase();
        return new Response(readFileSync(candidate), {
          headers: {
            "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "cache-control": safeRel.startsWith("assets/")
              ? "public, max-age=31536000, immutable"
              : "no-cache",
          },
        });
      }
      // Missing Vite static asset should 404 rather than silently returning index.html
      if (safeRel.startsWith("assets/")) {
        return c.text("Not found", 404);
      }
    }

    const indexPath = join(distRoot, "index.html");
    if (existsSync(indexPath)) {
      return new Response(readFileSync(indexPath), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      });
    }
    return c.text("Not found", 404);
  });

  return {
    app,
    repo,
    collab,
    events,
    config,
    close() {
      collab.dispose();
      db.close();
    },
  };
}
