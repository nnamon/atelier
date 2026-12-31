import { resolve } from "node:path";

export interface AtelierConfig {
  mode: "local" | "production";
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  blobsDir: string;
  publicUrl: string;
  ownerSecret: string | null;
  apiKey: string | null;
  t3DispatchUrl: string | null;
  t3DispatchToken: string | null;
  maxAssetBytes: number;
  sandboxOffline: boolean;
  allowedCdns: string[];
  allowedOrigins: string[];
  localAssetRoots: string[];
  webDistDir: string;
  /** Automatic backups are off unless this is set. */
  backupDir: string | null;
  backupIntervalMinutes: number;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AtelierConfig {
  const mode = env.ATELIER_MODE === "production" ? "production" : "local";
  const host = env.ATELIER_HOST || (mode === "production" ? "0.0.0.0" : "127.0.0.1");
  const port = Number(env.ATELIER_PORT || env.PORT || 4173);
  const dataDir = resolve(env.ATELIER_DATA_DIR || "./data");
  const dbPath = env.ATELIER_DB_PATH || resolve(dataDir, "atelier.db");
  const blobsDir = resolve(dataDir, "blobs");
  const publicUrl = (env.ATELIER_PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, "");
  const ownerSecret = env.ATELIER_OWNER_SECRET?.trim() || null;
  const apiKey = env.ATELIER_API_KEY?.trim() || ownerSecret;

  if (mode === "production" && !ownerSecret) {
    throw new Error(
      "ATELIER_OWNER_SECRET is required when ATELIER_MODE=production. Refusing to boot unprotected."
    );
  }

  const allowedCdns = (env.ATELIER_ALLOWED_CDNS?.trim() || "https://esm.sh https://cdn.jsdelivr.net https://unpkg.com")
    .split(/\s+/)
    .filter(Boolean);

  const originSet = new Set<string>();
  try {
    originSet.add(new URL(publicUrl).origin);
  } catch {
    // ignore invalid publicUrl
  }
  if (mode === "local") {
    originSet.add(`http://localhost:${port}`);
    originSet.add(`http://127.0.0.1:${port}`);
    originSet.add("http://localhost:5173");
    originSet.add("http://127.0.0.1:5173");
  }
  if (env.ATELIER_ALLOWED_ORIGINS) {
    for (const o of env.ATELIER_ALLOWED_ORIGINS.split(/[\s,]+/).filter(Boolean)) {
      originSet.add(o.replace(/\/+$/, ""));
    }
  }

  const localAssetRoots = (env.ATELIER_LOCAL_ASSET_ROOTS ?? "")
    .split(":")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => resolve(p));

  const maxAssetBytes = Number(env.ATELIER_MAX_ASSET_BYTES || 50 * 1024 * 1024);
  if (!(maxAssetBytes > 0)) throw new Error("ATELIER_MAX_ASSET_BYTES must be a number of bytes, such as 104857600");

  const backupIntervalMinutes = Number(env.ATELIER_BACKUP_INTERVAL_MINUTES || 60);
  if (!(backupIntervalMinutes >= 1 && backupIntervalMinutes <= 10_080)) {
    throw new Error("ATELIER_BACKUP_INTERVAL_MINUTES must be between 1 and 10080");
  }

  return {
    mode,
    host,
    port,
    dataDir,
    dbPath,
    blobsDir,
    publicUrl,
    ownerSecret,
    apiKey,
    t3DispatchUrl: env.ATELIER_T3_DISPATCH_URL?.trim() || null,
    t3DispatchToken: env.ATELIER_T3_DISPATCH_TOKEN?.trim() || null,
    maxAssetBytes,
    sandboxOffline: env.ATELIER_SANDBOX_OFFLINE === "true",
    allowedCdns,
    allowedOrigins: Array.from(originSet),
    localAssetRoots,
    backupDir: env.ATELIER_BACKUP_DIR?.trim() ? resolve(env.ATELIER_BACKUP_DIR.trim()) : null,
    backupIntervalMinutes,
    webDistDir: resolve(
      env.ATELIER_WEB_DIST_DIR || new URL("../../web/dist", import.meta.url).pathname
    ),
  };
}
