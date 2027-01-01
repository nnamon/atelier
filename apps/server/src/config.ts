import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface AtelierConfig {
  mode: "local" | "production";
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  blobsDir: string;
  publicUrl: string;
  /** What links to this Atelier can start with. Visitors from the internet only get to know the public address. */
  addresses: string[];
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

/**
 * Something to put right before Atelier starts, such as a setting that cannot be meant. Going on without it would leave
 * people with less than they asked for: a server that anybody can use, or no backups.
 */
export class StartError extends Error {}

/** A CSP source: a scheme such as `https:`, or a host with an optional scheme, port and path. */
const SITE = /^(?:(?:https?|wss?|data|blob):|(?:(?:https?|wss?):\/\/)?(?:\*|(?:\*\.)?[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?(?:\/[^"'<>]*)?)$/i;
/** Sources that are used unchanged. All others get `https://`. A digit after the colon is a port, as in `data:8080`. */
const HAS_SCHEME = /^(?:\*$|(?:https?|wss?|data|blob):(?!\d))/i;
const OWN_SECRET = "Choose one of your own, for example with: openssl rand -hex 24";

export function loadConfig(env: Record<string, string | undefined> = process.env): AtelierConfig {
  const read = (name: string) => env[`ATELIER_${name}`]?.trim() ?? "";
  const list = (name: string) => read(name).split(/[\s,;]+/).filter(Boolean);
  const wrong = (name: string, advice: string, value = read(name)) =>
    new StartError(`ATELIER_${name} ${advice}, not "${value}".`);
  const integer = (variable: string, fallback: number, min: number, max: number, advice: string) => {
    const text = env[variable]?.trim() ?? "";
    const value = Number(text || fallback);
    if (Number.isSafeInteger(value) && value >= min && value <= max) return value;
    throw new StartError(`${variable} must be ${advice}, not "${text}".`);
  };
  const address = (name: string, value = read(name)) => {
    const url = URL.canParse(value) ? new URL(value) : null;
    if (url && /^https?:$/.test(url.protocol)) return url;
    throw wrong(name, "must start with http:// or https://", value);
  };

  const mode = read("MODE").toLowerCase() || "local";
  if (mode !== "local" && mode !== "production") throw wrong("MODE", "must be local or production");
  const host = read("HOST") || (mode === "production" ? "0.0.0.0" : "127.0.0.1");
  const port = integer(read("PORT") ? "ATELIER_PORT" : "PORT", 4173, 0, 65_535, "a number up to 65535");
  const dataDir = resolve(read("DATA_DIR") || "./data");
  const ownerSecret = read("OWNER_SECRET") || null;
  const apiKey = read("API_KEY") || ownerSecret;

  if (mode === "production") {
    if (!ownerSecret) {
      throw new StartError(`ATELIER_MODE=production needs an ATELIER_OWNER_SECRET, which you sign in with. ${OWN_SECRET}`);
    }
    for (const name of ["OWNER_SECRET", "API_KEY"]) {
      if (/^replace-with-/.test(read(name))) {
        throw new StartError(`ATELIER_${name} is still the example from the README, which anybody can read. ${OWN_SECRET}`);
      }
    }
  }

  const publicUrl = read("PUBLIC_URL") ? address("PUBLIC_URL") : new URL(`http://localhost:${port}`);
  if (publicUrl.pathname !== "/") {
    throw wrong("PUBLIC_URL", "must be an address without a path, such as https://atelier.example.com");
  }
  const isLocal = mode === "local";
  const here = (port: number) => (isLocal ? [`http://localhost:${port}`, `http://127.0.0.1:${port}`] : []);
  const others = list("ALLOWED_ORIGINS").map((origin) => address("ALLOWED_ORIGINS", origin).origin);
  const addresses = [...new Set([publicUrl.origin, ...here(port), ...others])];

  const sites = list("ALLOWED_CDNS");
  const strange = sites.find((site) => !SITE.test(site));
  if (strange) throw wrong("ALLOWED_CDNS", "must be addresses such as https://esm.sh, separated by spaces", strange);

  const offline = read("SANDBOX_OFFLINE");
  const isOffline = /^(true|yes|on|1)$/i.test(offline);
  if (offline && !isOffline && !/^(false|no|off|0)$/i.test(offline)) throw wrong("SANDBOX_OFFLINE", "must be true or false");

  return {
    mode,
    host,
    port,
    dataDir,
    dbPath: read("DB_PATH") || resolve(dataDir, "atelier.db"),
    blobsDir: resolve(dataDir, "blobs"),
    publicUrl: publicUrl.origin,
    addresses: isLocal ? addresses : [publicUrl.origin],
    ownerSecret,
    apiKey,
    t3DispatchUrl: read("T3_DISPATCH_URL") ? address("T3_DISPATCH_URL").href : null,
    t3DispatchToken: read("T3_DISPATCH_TOKEN") || null,
    maxAssetBytes: integer("ATELIER_MAX_ASSET_BYTES", 50 * 1024 * 1024, 1, Number.MAX_SAFE_INTEGER, "a number of bytes, such as 209715200"),
    sandboxOffline: isOffline,
    allowedCdns:
      sites.length > 0
        ? sites.map((site) => (HAS_SCHEME.test(site) ? site : `https://${site}`))
        : ["https://esm.sh", "https://cdn.jsdelivr.net", "https://unpkg.com"],
    // `bun run dev` serves the app at a port of its own.
    allowedOrigins: [...addresses, ...here(5173)],
    localAssetRoots: read("LOCAL_ASSET_ROOTS")
      .split(":")
      .filter((root) => root.trim())
      .map((root) => resolve(root.trim())),
    backupDir: read("BACKUP_DIR") ? resolve(read("BACKUP_DIR")) : null,
    backupIntervalMinutes: integer("ATELIER_BACKUP_INTERVAL_MINUTES", 60, 1, 10_080, "a number from 1 to 10080"),
    webDistDir: resolve(read("WEB_DIST_DIR") || fileURLToPath(new URL("../../web/dist", import.meta.url))),
  };
}
