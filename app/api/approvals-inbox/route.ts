/**
 * GET /api/approvals-inbox
 *   ?overdue=true|false &minAmount=ZAR &maxAmount=ZAR &traveller=<userId>
 *   &routeType=single|dual|self &scope=org (administrators) &actorId=<id> (demo only)
 * Approval gates waiting on a person, with due times from the organisation's
 * setting (GET/PATCH /api/admin/approval-sla; dueAt is null when none is set).
 * Sorted by due time, then by how long they have waited.
 *
 * required mode: the signed-in approver's own gates; scope=org lets an
 * administrator see the whole organisation. demo mode: everything, or one
 * demo role's gates with actorId.
 *
 * Each call also runs the approval timer (lib/org/timers.ts): gates of
 * approvers who are away move to their stand-ins, and reminders that have
 * become due are sent, one e-mail per overdue gate (per approval round and
 * approver), never repeated on later calls. Nothing is decided automatically.
 * Items moved to a stand-in carry onBehalfOf.
 */
import { businessNowMs } from "@/lib/pipeline/clock";
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { forbidden, requireActor } from "@/lib/auth/access";
import { inboxItem, pendingApprovals, slaView } from "@/lib/org/approval-sla";
import { runApprovalTimers } from "@/lib/org/timers";
import { CALENDAR_NOTE, HOLIDAY_LIST_YEARS } from "@/lib/org/working-time";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };
const bad = (error: string, field: string) => Response.json({ error, field }, { status: 400, headers: NO_STORE });
const KEYS = new Set(["overdue", "minAmount", "maxAmount", "traveller", "routeType", "scope", "actorId"]);

function amount(value: string | null, field: string): number | undefined | Response {
  if (value === null) return undefined;
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed) || parsed < 0) return bad(`${field} must be a non-negative amount in ZAR.`, field);
  return parsed;
}

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const params = new URL(req.url).searchParams;
  for (const key of params.keys()) if (!KEYS.has(key)) return bad(`Unknown query parameter: ${key}.`, key);

  const overdue = params.get("overdue");
  if (overdue !== null && overdue !== "true" && overdue !== "false") return bad("overdue must be true or false.", "overdue");
  const min = amount(params.get("minAmount"), "minAmount");
  if (min instanceof Response) return min;
  const max = amount(params.get("maxAmount"), "maxAmount");
  if (max instanceof Response) return max;
  if (min !== undefined && max !== undefined && min > max) return bad("minAmount must not exceed maxAmount.", "minAmount");
  const routeType = params.get("routeType");
  if (routeType !== null && !["single", "dual", "self"].includes(routeType)) return bad("routeType must be single, dual or self.", "routeType");
  const traveller = params.get("traveller");
  const scope = params.get("scope");
  if (scope !== null && scope !== "org") return bad("scope must be org.", "scope");

  let orgId: string | null = null;
  let approverId: string | null = null;
  if (ctx.required) {
    if (params.has("actorId")) return bad("actorId is only for the demonstration; the session decides who you are.", "actorId");
    orgId = ctx.user.orgId;
    if (scope === "org") {
      if (ctx.user.role !== "admin") return forbidden("Only administrators can see the whole organisation's approvals.");
    } else {
      approverId = ctx.user.id;
    }
  } else {
    approverId = params.get("actorId") || null;
  }

  const now = new Date(businessNowMs());
  await runApprovalTimers(now, orgId);

  const items = pendingApprovals(orgId)
    .filter((item) => !approverId || item.approverId === approverId)
    .map((item) => inboxItem(item, now))
    .filter((item) =>
      (overdue === null || item.overdue === (overdue === "true")) &&
      (min === undefined || item.amountZar >= min) &&
      (max === undefined || item.amountZar <= max) &&
      (!traveller || item.travellerIds.includes(traveller) || item.ownerId === traveller) &&
      (!routeType || item.routeType === routeType))
    .sort((a, b) => (a.dueAt ?? "￿").localeCompare(b.dueAt ?? "￿") || b.workingHoursWaited - a.workingHoursWaited);

  const counts = { total: items.length, overdue: items.filter((item) => item.overdue).length };
  const slaOrg = orgId ?? db.state.organizations[0]?.id;
  const sla = slaOrg ? slaView(slaOrg) : null;
  return Response.json({ items, counts, sla, calendar: { note: CALENDAR_NOTE, holidayListYears: HOLIDAY_LIST_YEARS }, now: now.toISOString() }, { headers: NO_STORE });
}
