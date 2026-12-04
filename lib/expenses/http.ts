/**
 * Request handling shared by the receipt entry routes. A receipt arrives as
 * JSON, or as multipart/form-data with a JSON "data" part and an optional
 * "file" part (the receipt document).
 */
import { EntryError, MAX_FILE_BYTES } from "./entry";

/** Room for the form encoding around the largest allowed document. */
const MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024;

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export function entryErrorResponse(error: unknown): Response | null {
  if (error instanceof EntryError) {
    return json({ error: error.message, ...(error.field ? { field: error.field } : {}), ...(error.code ? { code: error.code } : {}) }, error.status);
  }
  return null;
}

export async function readEntryRequest(req: Request): Promise<{ body: Record<string, unknown>; file: File | null }> {
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new EntryError(`The request is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, 413, "file");
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.startsWith("multipart/form-data")) {
    let form: FormData;
    try { form = await req.formData(); } catch { throw new EntryError("The form could not be read.", 400); }
    const extra = [...new Set(form.keys())].find((key) => key !== "data" && key !== "file");
    if (extra) throw new EntryError(`Unknown form part: ${extra}. Send the details as "data" (JSON) and the document as "file".`, 400, extra);
    if (form.getAll("data").length !== 1 || form.getAll("file").length > 1) throw new EntryError('Send exactly one "data" part and at most one "file" part.', 400);
    const data = form.get("data");
    if (typeof data !== "string") throw new EntryError('"data" must be a JSON text part.', 400, "data");
    const file = form.get("file");
    if (file !== null && typeof file === "string") throw new EntryError('"file" must be a file.', 400, "file");
    return { body: parseObject(data), file: file as File | null };
  }
  if (!type.startsWith("application/json") && type !== "") throw new EntryError("Send application/json or multipart/form-data.", 415);
  return { body: parseObject(await req.text()), file: null };
}

function parseObject(text: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new EntryError("Request body must be a JSON object.", 400); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new EntryError("Request body must be a JSON object.", 400);
  return value as Record<string, unknown>;
}
