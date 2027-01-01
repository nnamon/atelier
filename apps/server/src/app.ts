import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { formatBytes } from "@atelier/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AtelierConfig } from "./config.js";
import { keepLog, openDatabase } from "./db/database.js";
import { storageProblem } from "./db/errors.js";
import { AtelierRepository } from "./db/repository.js";
import { CollabHub } from "./collab/rooms.js";
import { ArtifactEventBus } from "./collab/events.js";
import { isHostAllowed, isOriginAllowed } from "./auth/auth.js";
import { BackupScheduler } from "./backup/scheduler.js";
import { createApiRouter } from "./routes/api.js";
import { apiError, saveError } from "./routes/http.js";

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

const CLEAN_UP_MS = 60 * 60_000;

const gzip = promisify(zlib.gzip);
const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(javascript|json|manifest\+json)|image\/svg)/;

function acceptsGzip(req: Request): boolean {
  return (req.headers.get("accept-encoding") ?? "").includes("gzip");
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

const KIND_LABEL: Record<string, string> = {
  markdown: "Document",
  react: "Interactive app",
  html: "Interactive page",
  deck: "Slide deck",
  mermaid: "Diagram",
  svg: "Vector graphic",
  "3d": "3D scene",
};

export interface AtelierAppContext {
  app: Hono;
  repo: AtelierRepository;
  collab: CollabHub;
  events: ArtifactEventBus;
  config: AtelierConfig;
  backups: BackupScheduler;
  close(): void;
}

export function createAtelierApp(config: AtelierConfig): AtelierAppContext {
  const db = openDatabase(config.dbPath);
  const repo = new AtelierRepository(db, config.blobsDir, config.maxAssetBytes);
  const collab = new CollabHub(repo);
  const events = new ArtifactEventBus(db);
  collab.onHumanRevision = (artifactId, version, authorLabel, message) => {
    events.publish(artifactId, {
      type: "revision_created",
      authorType: "human",
      authorLabel,
      payload: { version, message },
    });
  };
  collab.onPresenceChange = () => events.pingWorkspace();

  const backups = new BackupScheduler(config, () => {
    collab.flushAll();
    return keepLog(db);
  });

  const cleanUp = () => {
    try {
      repo.cleanUp();
      events.cleanUp();
    } catch (err) {
      console.error("[atelier] could not clean up:", err);
    }
  };
  cleanUp();
  const cleaner = setInterval(cleanUp, CLEAN_UP_MS);
  cleaner.unref?.();

  const app = new Hono();
  const NOT_FOUND = { error: "No such endpoint. The API reference is at GET /api/docs.", code: "NOT_FOUND" };
  app.notFound((c) => c.json(NOT_FOUND, 404));
  app.onError((err, c) => {
    console.error("[atelier] request failed:", c.req.method, new URL(c.req.url).pathname, err);
    if (storageProblem(err)) return saveError(c, err);
    return apiError(c, 500, "INTERNAL", "Internal error");
  });

  // Baseline security headers (Referrer-Policy prevents leaking /s/:slug or /blob/:token URLs to CDNs)
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });

  app.use("*", async (c, next) => {
    const host = c.req.header("host");
    if (isHostAllowed(host, config)) return next();
    const error = `Atelier doesn't answer as ${host}. If that is one of its addresses, add http://${host} to ATELIER_ALLOWED_ORIGINS and start it again.`;
    return c.req.header("accept")?.includes("text/html") ? c.text(error, 403) : apiError(c, 403, "FORBIDDEN", error);
  });

  // Bun turns down what is too long by itself, but without a word. A file can come as base64, a third longer than it is.
  const maxBody = Math.max(config.maxAssetBytes, 50 * 1024 * 1024) * 1.4;
  app.use("*", async (c, next) => {
    const tooLong = () => {
      const limits = `A request can have up to ${formatBytes(maxBody)}, and a file up to ${formatBytes(config.maxAssetBytes)}.`;
      return apiError(c, 413, "TOO_LARGE", `This is too much at once. ${limits}`);
    };
    const { url, method, headers, signal, body } = c.req.raw;
    const length = c.req.header("content-length");
    if (Number(length) > maxBody) return tooLong();
    if (body && length === undefined) {
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of body) {
        size += part.byteLength;
        if (size > maxBody) return tooLong();
        parts.push(part);
      }
      c.req.raw = new Request(url, { method, headers, signal, body: Buffer.concat(parts) });
    }
    await next();
  });

  // Large documents and diffs compress ~5x, which matters on a phone over a tailnet.
  app.use("/api/*", async (c, next) => {
    await next();
    const type = c.res.headers.get("content-type") ?? "";
    if (!c.res.body || c.res.headers.has("content-encoding") || c.res.headers.has("content-range")) return;
    if (!acceptsGzip(c.req.raw) || !COMPRESSIBLE.test(type)) return;
    if (c.res.headers.get("cache-control")?.includes("no-transform")) return;
    const body = new Uint8Array(await c.res.arrayBuffer());
    const headers = new Headers(c.res.headers);
    const { status } = c.res;
    const compress = body.byteLength > 2048;
    if (compress) {
      headers.set("content-encoding", "gzip");
      headers.append("vary", "Accept-Encoding");
      headers.delete("content-length");
      // It names the bytes, and these are others.
      const etag = headers.get("etag");
      if (etag && !etag.startsWith("W/")) headers.set("etag", `W/${etag}`);
    }
    c.res = undefined;
    // In another thread: a page of many megabytes would hold up everybody else.
    c.res = new Response(compress ? await gzip(body) : body, { status, headers });
  });

  // Strict origin-checked CORS (never reflects arbitrary origins with credentials)
  app.use(
    "/api/*",
    cors({
      origin: (origin, c) => {
        if (!origin) return "";
        return isOriginAllowed(origin, config, c.req.header("host")) ? origin : "";
      },
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
      credentials: true,
    })
  );

  // Mount REST, Public Share, Binary Blob Asset, and MCP routes
  app.route("/", createApiRouter(repo, collab, config, events, backups));

  // Serve built React SPA and Vite `/assets/*` bundles cleanly
  const distRoot = resolve(config.webDistDir);
  const distPrefix = distRoot.endsWith(sep) ? distRoot : distRoot + sep;

  /** Gzipped static bundles keyed by path; hashed filenames never change content. */
  const gzipCache = new Map<string, Uint8Array<ArrayBuffer>>();
  const staticBody = (req: Request, path: string, headers: Record<string, string>): Response => {
    const raw = new Uint8Array(readFileSync(path));
    if (!acceptsGzip(req) || !COMPRESSIBLE.test(headers["content-type"] ?? "")) {
      return new Response(raw, { headers });
    }
    const key = `${path}:${statSync(path).mtimeMs}`;
    let gz = gzipCache.get(key);
    if (!gz) gzipCache.set(key, (gz = Bun.gzipSync(raw)));
    return new Response(gz, {
      headers: { ...headers, "content-encoding": "gzip", vary: "Accept-Encoding" },
    });
  };

  app.get("*", (c) => {
    const reqPath = new URL(c.req.url).pathname;
    if (reqPath.startsWith("/api/") || reqPath === "/mcp" || reqPath.startsWith("/blob/")) {
      return c.json(NOT_FOUND, 404);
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
        return staticBody(c.req.raw, candidate, {
          "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "cache-control": safeRel.startsWith("assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        });
      }
      // Missing Vite static asset should 404 rather than silently returning index.html
      if (safeRel.startsWith("assets/")) {
        return c.text("Not found", 404);
      }
    }

    const indexPath = join(distRoot, "index.html");
    if (existsSync(indexPath)) {
      let html = readFileSync(indexPath, "utf8");
      // Link unfurls (Slack, iMessage, Discord) never run JS, so shares carry their title in the HTML.
      const shareSlug = reqPath.match(/^\/s\/([a-z0-9-]+)\/?$/i)?.[1];
      const shared = shareSlug ? repo.getPublicArtifact(shareSlug) : null;
      if (shared) {
        const title = escapeHtml(shared.title);
        const description = `${KIND_LABEL[shared.kind] ?? "Artifact"} shared from Navuln Atelier`;
        html = html.replace(
          /<title>[^<]*<\/title>/,
          () =>
            `<title>${title}</title>\n    <meta property="og:title" content="${title}" />\n` +
            `    <meta property="og:type" content="article" />\n` +
            `    <meta property="og:description" content="${description}" />\n` +
            (shared.visibility === "unlisted" ? `    <meta name="robots" content="noindex" />\n` : "")
        );
      }
      html = html.replace("</head>", () => `  <meta name="atelier-addresses" content="${escapeHtml(config.addresses.join(" "))}" />\n  </head>`);
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "cache-control": "no-cache",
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
    backups,
    close() {
      clearInterval(cleaner);
      backups.stop();
      collab.dispose();
      repo.searchIndex.stop();
      db.close();
    },
  };
}
