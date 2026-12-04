/**
 * POST /api/trips/{id}/start-expense
 *
 * After a booking trip closes (status=booked, stage=done), kick off the
 * expense reconciliation pipeline. We create a NEW trip in the expense
 * pipeline so the audit chain stays clean — the booking trip stays
 * immutable post-distribute. In the demonstration the claim is seeded with
 * the 13 sample receipts so MATCH has something to show. With real sign-in
 * (SAFIRI_AUTH_MODE=required) it starts empty: sample receipts would be
 * fabricated expenses. Receipts are then added through
 * POST /api/expenses/receipts.
 *
 * Returns the new trip's id; the client should navigate to it.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { startTrip } from "@/lib/pipeline/runner";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id, { operate: true });
  if (denied) return denied;
  const source = db.state.trips.find((t) => t.id === id);
  if (!source) return json({ error: "trip not found" }, 404);
  if (source.pipeline !== "booking" || source.stage !== "done" || !source.paymentRecord) {
    return json({ error: "Finish the booking workflow before starting expense reconciliation." }, 409);
  }

  try {
    const expenseTrip = await db.tx(() => {
      // Reuse only a claim that belongs to this booking's owner; a claim someone
      // else linked to it is never handed back as theirs.
      const existing = db.state.trips.find((t) =>
        t.pipeline === "expense" && t.sourceTripId === source.id &&
        t.ownerId === source.ownerId && t.orgId === source.orgId);
      if (existing) return existing;
      return startTrip(
        `Reconcile expenses from ${source.destination || "trip"} (${source.id}).`,
        {
          initiatorId: source.ownerId,
          pipeline: "expense",
          deterministic: true,
          tripSeed: {
            sourceTripId: source.id,
            origin: source.origin,
            destination: source.destination,
            startDate: source.startDate,
            endDate: source.endDate,
            travellerIds: source.travellerIds,
            costCentreId: source.costCentreId,
            seedReceipts: !actor.required,
          } as never,
        },
      );
    });
    return json({ trip: expenseTrip });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
