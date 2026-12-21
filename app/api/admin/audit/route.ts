/**
 * GET /api/admin/audit?action=&actorId=&subjectKind=&subjectId=&from=&to=&q=&page=&pageSize=
 * The organisation's audit trail, read-only, newest first. Filters:
 *   action      exact ("admin:user:create") or a prefix ending in ":" or "*"
 *   actorId, subjectKind, subjectId   exact
 *   from, to    YYYY-MM-DD, inclusive, on the entry's recorded time (UTC)
 *   q           text in action, subject id, actor id or actor name
 *   page (1…), pageSize (1–200, default 50)
 * → { entries: [{ id, at, businessAt, actorId, actorName, actorKind, action,
 *     subjectKind, subjectId, payload }], page, pageSize, total, actions,
 *     subjectKinds, chainOk }.
 * Protected profile values and secrets in payloads are shown as
 * "[protected]". Administrators and finance (as GET /api/audit), with
 * SAFIRI_AUTH_MODE=required only; each sees only their organisation.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { canReadAudit, forbidden, requireActor } from "@/lib/auth/access";
import { badRequest, json } from "@/lib/auth/admin";
import { getAuthMode } from "@/lib/server/config";
import { auditTrail, parseAuditQuery } from "@/lib/org/audit-view";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  if (getAuthMode() !== "required") return forbidden("The audit trail requires SAFIRI_AUTH_MODE=required.");
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  if (!ctx.required) return forbidden("The audit trail requires SAFIRI_AUTH_MODE=required.");
  if (!canReadAudit(ctx.user)) return forbidden("Only administrators and finance can read the audit trail.");
  const query = parseAuditQuery(new URL(req.url).searchParams);
  if ("error" in query) return badRequest(query.error, query.field);
  return json(auditTrail(ctx.user, query));
}
