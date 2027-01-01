import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AtelierConfig } from "../config.js";

const SESSION_COOKIE = "atelier_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

// Simple fixed-window login rate limiter (10 attempts / 5 min per client key)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  for (const [other, { resetAt }] of loginAttempts) if (now > resetAt) loginAttempts.delete(other);
  const entry = loginAttempts.get(key);
  if (!entry) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return { allowed: true };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count++;
  return { allowed: true };
}

export function resetLoginRateLimit(key: string): void {
  loginAttempts.delete(key);
}

/**
 * Constant-time string comparison via SHA-256 digests (avoids leaking secret length).
 */
function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

function signToken(secret: string, exp: number): string {
  const payload = `owner.${exp}`;
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function verifySessionCookie(secret: string, raw: string | undefined): boolean {
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3 || parts[0] !== "owner") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = signToken(secret, exp);
  return safeEqual(expected, raw);
}

/** IP addresses, and names that nobody on the internet can get: those of a home or company network, and of a tailnet. */
const PRIVATE_NAME = /^[\d.]+$|^[^.]+$|\.(?:local|localhost|lan|home|internal|home\.arpa|ts\.net)$/;

/**
 * Without a sign-in, strangers are kept out because they can't reach this server. But a website can have its own name lead
 * here, and then read and change everything through the browser of whoever visits it (DNS rebinding). So this Atelier only
 * answers to a name that can't be a website's, or that somebody has given it.
 */
export function isHostAllowed(host: string | null | undefined, config: AtelierConfig): boolean {
  if (config.mode === "production" || !host) return true;
  if (!URL.canParse(`http://${host}`)) return false;
  const name = new URL(`http://${host}`).hostname.replace(/\.$/, "");
  return PRIVATE_NAME.test(name) || config.allowedOrigins.some((origin) => new URL(origin).hostname === name);
}

export function isOriginAllowed(
  origin: string | null | undefined,
  config: AtelierConfig,
  reqHost?: string | null
): boolean {
  if (!origin) return true; // Non-browser clients (curl, MCP, native)
  const clean = origin.replace(/\/+$/, "");
  if (config.allowedOrigins.includes(clean)) return true;

  // Allow same-origin requests matching Host header (e.g. Tailscale IP/MagicDNS in local mode)
  if (reqHost && isHostAllowed(reqHost, config)) {
    try {
      const parsed = new URL(clean);
      if (parsed.host === reqHost) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function isRawRequestAuthenticated(req: Request, config: AtelierConfig): boolean {
  if (config.mode === "local") return true;

  const authHeader = req.headers.get("authorization") ?? "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (config.apiKey && safeEqual(token, config.apiKey)) return true;
    if (config.ownerSecret && safeEqual(token, config.ownerSecret)) return true;
  }

  const cookieHeader = req.headers.get("cookie") ?? "";
  const match = cookieHeader.match(/(?:^|;\s*)atelier_session=([^;]+)/);
  if (match && config.ownerSecret) {
    try {
      const decoded = decodeURIComponent(match[1]!);
      if (verifySessionCookie(config.ownerSecret, decoded)) return true;
    } catch {
      return false;
    }
  }

  return false;
}

export function isRequestAuthenticated(c: Context, config: AtelierConfig): boolean {
  if (config.mode === "local") return true;

  const authHeader = c.req.header("authorization") ?? "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (config.apiKey && safeEqual(token, config.apiKey)) return true;
    if (config.ownerSecret && safeEqual(token, config.ownerSecret)) return true;
  }

  const cookie = getCookie(c, SESSION_COOKIE);
  if (config.ownerSecret && verifySessionCookie(config.ownerSecret, cookie)) {
    return true;
  }

  return false;
}

export function verifyOwnerSecret(candidate: string, config: AtelierConfig): boolean {
  if (config.mode === "local") return true;
  if (!config.ownerSecret) return false;
  return safeEqual(candidate, config.ownerSecret);
}

export function issueOwnerSession(c: Context, config: AtelierConfig): void {
  if (!config.ownerSecret) return;
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const token = signToken(config.ownerSecret, exp);
  const proto = c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.replace(":", "");
  const isHttps = config.publicUrl.startsWith("https://") || proto === "https";
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttps,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

/** Whoever comes back before their sign-in runs out never has to sign in again. */
export function renewOwnerSession(c: Context, config: AtelierConfig): void {
  if (config.ownerSecret && verifySessionCookie(config.ownerSecret, getCookie(c, SESSION_COOKIE))) issueOwnerSession(c, config);
}

export function clearOwnerSession(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export function requireOwnerAuth(config: AtelierConfig): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header("origin");
    const host = c.req.header("host");
    if (origin && !isOriginAllowed(origin, config, host)) {
      const error = `Requests from ${origin} are not allowed. If this Atelier has that address, add it to ATELIER_ALLOWED_ORIGINS.`;
      return c.json({ error, code: "FORBIDDEN" }, 403);
    }
    if (isRequestAuthenticated(c, config)) {
      await next();
      return;
    }
    return c.json({ error: "Authentication required. Send `Authorization: Bearer <ATELIER_API_KEY>`.", code: "UNAUTHORIZED" }, 401);
  };
}
