/**
 * DELETE /api/approvals-inbox/out-of-office/{id}[?actorId=<id> demo]
 *   Ends a period away now, or cancels one that has not started. The person
 *   away or an administrator. New approvals go to them again; gates already
 *   moved stay with the stand-in and decisions made stand.
 *   → 200 { absence }   404 not_found   403 forbidden   409 absence_ended
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { requireActor } from "@/lib/auth/access";
import { absenceView, endAbsence } from "@/lib/org/out-of-office";
import { absenceActor, absenceErrorResponse } from "@/lib/org/out-of-office-http";

export const runtime = "nodejs";

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const id = (await params).id;
  const query = new URL(req.url).searchParams;
  const actor = absenceActor(ctx, query.get("actorId"));
  if (actor instanceof Response) return actor;
  try {
    const absence = await db.tx(() => endAbsence(actor, id, !ctx.required || actor.role === "admin"));
    return Response.json({ absence: absenceView(absence) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const response = absenceErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
