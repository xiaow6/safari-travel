/**
 * POST /api/admin/users/import?mode=dry-run|apply   (default dry-run)
 *   Body: the CSV itself (Content-Type text/csv), or multipart/form-data with
 *   the CSV in "file". At most 512 KiB and 2,000 rows.
 *   Columns: email, first name, last name, role, department, cost centre
 *   (id or code), manager email, and optionally base city (IATA city code
 *   or a known city name; without the column base cities stay as they are).
 *   → 200 { mode, applied, summary: { rows, create, update, unchanged, error },
 *           rows: [{ line, email, action: create|update|unchanged|error, userId,
 *                    changes?, notes?, errors?: [{ field, reason }] }] }
 *   dry-run changes nothing. apply validates the file again and applies every
 *   valid row in one transaction (rows with errors are skipped and listed).
 *   Nobody is deactivated or reactivated, the last active administrator keeps
 *   the role, and no setup link is issued (POST /api/admin/users/setup-links).
 *   400 { code: csv_invalid | csv_empty | csv_columns | too_many_rows | file_too_large }.
 * Administrators only, SAFIRI_AUTH_MODE=required only. Applied changes are audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { badRequest, json, requireAdmin } from "@/lib/auth/admin";
import { applyImport, ImportFileError, importSummary, MAX_IMPORT_BYTES, planImport } from "@/lib/org/user-import";

export const runtime = "nodejs";

async function readCsv(req: Request): Promise<string | Response> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_IMPORT_BYTES + 64 * 1024) return json({ error: `The file is larger than ${MAX_IMPORT_BYTES / 1024} KiB.`, code: "file_too_large" }, 400);
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") return badRequest("Send the CSV as the form field \"file\".", "file");
    if (file.size > MAX_IMPORT_BYTES) return json({ error: `The file is larger than ${MAX_IMPORT_BYTES / 1024} KiB.`, code: "file_too_large" }, 400);
    return file.text();
  }
  if (!type.startsWith("text/csv") && !type.startsWith("text/plain")) return badRequest("Send the CSV as text/csv, or as multipart/form-data with a \"file\" field.");
  return req.text();
}

export async function POST(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const params = new URL(req.url).searchParams;
  const extra = [...params.keys()].find((key) => key !== "mode");
  if (extra) return badRequest(`Unknown query parameter: ${extra}.`, extra);
  const mode = params.get("mode") ?? "dry-run";
  if (mode !== "dry-run" && mode !== "apply") return badRequest("mode must be dry-run or apply.", "mode");
  const text = await readCsv(req);
  if (text instanceof Response) return text;
  try {
    if (mode === "dry-run") {
      const { rows } = planImport(admin.orgId, text);
      return json({ mode, applied: false, summary: importSummary(rows), rows });
    }
    const { rows } = await db.tx(() => applyImport(admin, text));
    return json({ mode, applied: true, summary: importSummary(rows), rows });
  } catch (error) {
    if (error instanceof ImportFileError) return json({ error: error.message, code: error.code }, 400);
    throw error;
  }
}
