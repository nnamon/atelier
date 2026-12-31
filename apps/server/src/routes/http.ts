import type { Context } from "hono";
import type { ZodError } from "zod";
import { describeError, storageProblem } from "../db/errors.js";

export function apiError(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 507,
  code: string,
  message: string,
  details?: unknown
) {
  return c.json(details !== undefined ? { error: message, code, details } : { error: message, code }, status);
}

/** The answer to a request that could not be saved: bad input, unless the disk is in the way. */
export function saveError(c: Context, err: unknown) {
  return storageProblem(err)
    ? apiError(c, 507, "STORAGE", describeError(err))
    : apiError(c, 400, "BAD_REQUEST", describeError(err));
}

export function zodError(c: Context, err: ZodError) {
  const messages = err.issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(": "));
  return apiError(c, 400, "VALIDATION_ERROR", messages.slice(0, 5).join("; "), err.flatten());
}

const STILL_HERE_MS = 20_000;

/**
 * The JSON that `work` comes to, however long that takes. Many proxies hang up when they hear nothing for a minute, and
 * some clients after five, so a space goes out now and then, which JSON allows before a value.
 * The signal of `work` says that nobody is listening any more.
 */
export function eventualJson(c: Context, work: (signal: AbortSignal) => Promise<unknown>): Response {
  const encoder = new TextEncoder();
  const listening = new AbortController();
  const leave = () => listening.abort();
  c.req.raw.signal.addEventListener("abort", leave, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => !listening.signal.aborted && controller.enqueue(encoder.encode(text));
      send(" ");
      const stillHere = setInterval(send, STILL_HERE_MS, " ");
      try {
        send(JSON.stringify(await work(listening.signal)));
        if (!listening.signal.aborted) controller.close();
      } catch (err) {
        console.error("[atelier] request failed:", c.req.method, c.req.path, err);
        controller.error(err);
      } finally {
        clearInterval(stillHere);
        c.req.raw.signal.removeEventListener("abort", leave);
      }
    },
    cancel: leave,
  });
  return new Response(body, {
    headers: {
      "content-type": "application/json",
      // Whoever collects the answer to compress it, or to send it on in one piece, would hold back the spaces.
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
