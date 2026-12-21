/**
 * GET  /api/approvals-inbox/out-of-office[?scope=org][&actorId=<id> demo]
 *   { absences: [...], standingInFor: [...], now }
 *   Your own periods away and the ones where you are the stand-in; with
 *   scope=org (administrators) everyone's in the organisation.
 * POST /api/approvals-inbox/out-of-office
 *   { userId? (administrators: someone else), standInId, startDate, endDate, note? }
 *   → 201 { absence, moved: [...], skipped: [...] }
 *   Dates are South African calendar days, both inclusive. While the period is
 *   active, approvals that would go to the person go to the stand-in, and
 *   pending ones move there (moved); a gate the stand-in may not decide stays
 *   (skipped, with the reason). Errors: 400 invalid (field), 403, 404,
 *   409 absence_overlap | stand_in_loop | user_deactivated.
 * Demo mode: actorId (query or body) names the demonstration person.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { forbidden, requireActor } from "@/lib/auth/access";
import { absenceNow, absencesOf, absenceView, createAbsence } from "@/lib/org/out-of-office";
import { absenceActor, absenceErrorResponse, reply } from "@/lib/org/out-of-office-http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const params = new URL(req.url).searchParams;
  const extra = [...params.keys()].find((key) => !["scope", "actorId"].includes(key));
  if (extra) return reply({ error: `Unknown query parameter: ${extra}.`, field: extra }, 400);
  if (ctx.required && params.has("actorId")) return reply({ error: "actorId is only for the demonstration.", field: "actorId" }, 400);
  const scope = params.get("scope");
  if (scope !== null && scope !== "org") return reply({ error: "scope must be org.", field: "scope" }, 400);
  const actor = absenceActor(ctx, params.get("actorId"));
  if (actor instanceof Response) return actor;
  const isAdmin = !ctx.required || actor.role === "admin";
  if (scope === "org" && !isAdmin) return forbidden("Only administrators can see everyone's periods away.");
  const at = absenceNow();
  const all = absencesOf(actor.orgId);
  return reply({
    absences: (scope === "org" ? all : all.filter((absence) => absence.userId === actor.id)).map((absence) => absenceView(absence, at)),
    standingInFor: all.filter((absence) => absence.standInId === actor.id).map((absence) => absenceView(absence, at)),
    now: at.toISOString(),
  });
}

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const text = await req.text().catch(() => "");
  if (text.length > 8 * 1024) return reply({ error: "Request body is too large." }, 400);
  let body: Record<string, unknown>;
  try {
    const parsed = text ? JSON.parse(text) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed;
  } catch {
    return reply({ error: "Request body must be a JSON object." }, 400);
  }
  const { actorId, ...input } = body;
  if (ctx.required && actorId !== undefined) return reply({ error: "actorId is only for the demonstration.", field: "actorId" }, 400);
  const actor = absenceActor(ctx, actorId);
  if (actor instanceof Response) return actor;
  try {
    const result = await db.tx(() => createAbsence(actor, input, !ctx.required || actor.role === "admin"));
    return reply({ absence: absenceView(result.absence), moved: result.moved, skipped: result.skipped }, 201);
  } catch (error) {
    const response = absenceErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
