/**
 * POST /api/admin/notifications/{id}/retry
 *     Re-queue a failed or suppressed e-mail with a fresh attempt budget.
 *     The delivery loop picks it up within seconds. A suppressed e-mail is
 *     suppressed again unless the allow-list now includes the address.
 * Administrators only, SAFIRI_AUTH_MODE=required only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { auditAdmin, badRequest, conflict, json, readObject, requireAdmin, unknownKey } from "@/lib/auth/admin";
import { requeue } from "@/lib/notify/worker";
import { notificationView } from "@/lib/notify/view";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, []);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);

  return db.tx(() => {
    const row = (db.state.notificationOutbox ?? []).find((candidate) => candidate.id === id && candidate.orgId === admin.orgId);
    if (!row) return json({ error: "notification not found" }, 404);
    if (row.status !== "failed" && row.status !== "suppressed") {
      return conflict(`Only failed or suppressed notifications can be retried; this one is ${row.status}.`, "not_retryable");
    }
    const previous = { status: row.status, attempts: row.attempts, lastError: row.lastError ?? null };
    requeue(row);
    auditAdmin(admin, "admin:notification:retry", "notification", row.id, previous);
    return json({ notification: notificationView(row) });
  });
}
