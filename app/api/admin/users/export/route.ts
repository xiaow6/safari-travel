/**
 * GET /api/admin/users/export?status=all|active   (default all)
 *   The organisation's people as CSV in the import format (email, first name,
 *   last name, role, department, cost centre, manager email, base city). Cells that look
 *   like spreadsheet formulas are prefixed with an apostrophe.
 * Administrators only, SAFIRI_AUTH_MODE=required only. Audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { auditAdmin, badRequest, requireAdmin } from "@/lib/auth/admin";
import { exportUsersCsv } from "@/lib/org/user-import";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const params = new URL(req.url).searchParams;
  const extra = [...params.keys()].find((key) => key !== "status");
  if (extra) return badRequest(`Unknown query parameter: ${extra}.`, extra);
  const status = params.get("status") ?? "all";
  if (status !== "all" && status !== "active") return badRequest("status must be all or active.", "status");
  const csv = exportUsersCsv(admin.orgId, status === "all");
  await db.tx(() => auditAdmin(admin, "admin:users:export", "policy", admin.orgId, { status, rows: csv.split("\r\n").length - 2 }));
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="users-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
