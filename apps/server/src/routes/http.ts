import type { Context } from "hono";
import type { ZodError } from "zod";

export function apiError(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500,
  code: string,
  message: string,
  details?: unknown
) {
  return c.json(details !== undefined ? { error: message, code, details } : { error: message, code }, status);
}

export function zodError(c: Context, err: ZodError) {
  const flat = err.flatten();
  const firstMsg =
    flat.formErrors[0] ??
    Object.entries(flat.fieldErrors)
      .map(([k, v]) => `${k}: ${(v as string[] | undefined)?.[0] ?? "invalid"}`)
      .find(Boolean) ??
    "Validation failed";
  return apiError(c, 400, "VALIDATION_ERROR", firstMsg, flat);
}
