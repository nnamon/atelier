#!/usr/bin/env bun
/**
 * Thin stdio-to-HTTP MCP proxy for local coding harnesses that speak stdio.
 * Forwards every JSON-RPC request to the running Navuln Atelier HTTP server (`/mcp`)
 * so live WebSocket updates, Yjs CRDT merges, and agent presence work identically
 * across HTTP and stdio clients.
 *
 * Env:
 *   ATELIER_URL (or ATELIER_PUBLIC_URL) — default: http://127.0.0.1:4173
 *   ATELIER_API_KEY / ATELIER_OWNER_SECRET — optional Bearer token for production
 */
import { createInterface } from "node:readline";

const baseUrl = (
  process.env.ATELIER_URL ??
  process.env.ATELIER_PUBLIC_URL ??
  "http://127.0.0.1:4173"
).replace(/\/+$/, "");
const token = process.env.ATELIER_API_KEY?.trim() || process.env.ATELIER_OWNER_SECRET?.trim() || "";
const endpoint = `${baseUrl}/mcp`;

export async function forwardStdioLine(line: string, targetUrl = endpoint, bearer = token): Promise<string | null> {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed: { id?: unknown } | null = null;
  try {
    parsed = JSON.parse(trimmed) as { id?: unknown };
  } catch {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (bearer) {
    headers.authorization = `Bearer ${bearer}`;
  }

  try {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers,
      body: trimmed,
    });

    // Notifications (no id) may return 202 Accepted with empty body
    const text = await res.text();
    if (!text.trim()) return null;

    if (!res.ok) {
      return JSON.stringify({
        jsonrpc: "2.0",
        id: parsed?.id ?? null,
        error: { code: -32000, message: `Atelier HTTP ${res.status}: ${text.slice(0, 300)}` },
      });
    }
    return text.trim();
  } catch (err) {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: parsed?.id ?? null,
      error: {
        code: -32001,
        message: `Could not reach Navuln Atelier at ${targetUrl}: ${err instanceof Error ? err.message : String(err)}`,
      },
    });
  }
}

if (import.meta.main) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const out = await forwardStdioLine(line);
    if (out) {
      process.stdout.write(out + "\n");
    }
  });
}
