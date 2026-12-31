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

/** The `file` parts of a multipart form. */
export function uploadedFiles(form: FormData): File[] {
  return form.getAll("file").filter((f): f is File => f instanceof File);
}

export async function uploadBytes(file: File): Promise<Uint8Array> {
  // Some Bun versions (seen in 1.2.15) lose the name and contents of files that start with a zero byte (ICO, MP4, TTF).
  if (!file.name && file.size === 0) {
    throw new Error("A file arrived empty and unnamed. Update Bun, or send it as JSON with `base64`.");
  }
  return new Uint8Array(await file.arrayBuffer());
}

export function zodError(c: Context, err: ZodError) {
  const flat = err.flatten();
  const messages = [
    ...flat.formErrors,
    ...Object.entries(flat.fieldErrors).map(([k, v]) => `${k}: ${(v as string[] | undefined)?.[0] ?? "invalid"}`),
  ];
  const firstMsg = messages.join("; ") || "Validation failed";
  return apiError(c, 400, "VALIDATION_ERROR", firstMsg, flat);
}
