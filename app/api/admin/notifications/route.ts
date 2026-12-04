/**
 * GET /api/admin/notifications?status=&page=1&pageSize=25
 *     The e-mail outbox of the administrator's organisation, newest first,
 *     with per-status counts. Bodies are not returned.
 * Administrators only, SAFIRI_AUTH_MODE=required only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { badRequest, json, requireAdmin } from "@/lib/auth/admin";
import { notificationView } from "@/lib/notify/view";

export const runtime = "nodejs";

const STATUSES = ["pending", "sending", "sent", "failed", "suppressed"] as const;

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const params = new URL(req.url).searchParams;
  const extra = [...params.keys()].find((key) => !["status", "page", "pageSize"].includes(key));
  if (extra) return badRequest(`Unknown query parameter: ${extra}.`, extra);
  const status = params.get("status");
  if (status !== null && !(STATUSES as readonly string[]).includes(status)) {
    return badRequest(`status must be one of ${STATUSES.join(", ")}.`, "status");
  }
  const int = (raw: string | null, fallback: number) => (raw === null ? fallback : /^\d{1,6}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : null);
  const page = int(params.get("page"), 1);
  if (page === null) return badRequest("page must be a positive integer.", "page");
  const pageSize = int(params.get("pageSize"), 25);
  if (pageSize === null || pageSize > 100) return badRequest("pageSize must be an integer from 1 to 100.", "pageSize");

  const mine = (db.state.notificationOutbox ?? []).filter((row) => row.orgId === admin.orgId);
  const counts = Object.fromEntries(STATUSES.map((key) => [key, mine.filter((row) => row.status === key).length]));
  const rows = mine.filter((row) => !status || row.status === status).reverse();
  return json({
    counts,
    total: rows.length,
    page,
    pageSize,
    notifications: rows.slice((page - 1) * pageSize, page * pageSize).map(notificationView),
  });
}
