/**
 * POST /api/trips/start
 * Body: { prompt: string, actorId?: string, pipeline?: "booking" | "expense",
 *         tripSeed?: Partial<Trip>, justification?: string }
 *
 * Required sign-in mode: cart legs in tripSeed.bookings are validated and then
 * discarded; the plan stage builds the cart from server-issued offers, so no
 * price the browser sent reaches the approver. Demo mode (DEMO ONLY) keeps
 * scenario seed bookings as they are.
 *
 * `justification`: the traveller's reason when the cart is outside policy
 * (lib/policy/justification.ts); stored on the trip and in the audit log.
 *
 * Starts a fresh Trip, runs Stage 1 (PLAN for booking / MATCH for expense)
 * via the pipeline runner. Returns the full Trip including the first
 * stageOutput so the UI can render immediately.
 *
 * 400 on bad input.
 * 422 (Unprocessable Entity) when the AI's output violates the stage contract.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, requireActor } from "@/lib/auth/access";
import { sanitiseTripSeed } from "@/lib/auth/trip-seed";
import { db } from "@/lib/db/store";
import { startTrip } from "@/lib/pipeline/runner";
import type { Trip } from "@/lib/db/schema";
import { ContractViolationError } from "@/lib/pipeline/contract-check";
import { ApprovalRoutingError } from "@/lib/org/approval-policy";
import { cleanJustification, evaluateTripPolicy, recordJustification } from "@/lib/policy";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const body = (await req.json().catch(() => null)) as {
    prompt?: string;
    actorId?: string;
    pipeline?: "booking" | "expense";
    tripSeed?: Record<string, unknown>;
    justification?: string;
    deterministic?: boolean;
    strict?: boolean;
  } | null;
  if (typeof body?.prompt !== "string" || !body.prompt.trim()) {
    return json({ error: "prompt required" }, 400);
  }
  if (body.prompt.length > 10_000) return json({ error: "prompt is too long" }, 400);
  if (body.pipeline && body.pipeline !== "booking" && body.pipeline !== "expense") {
    return json({ error: "pipeline must be booking or expense" }, 400);
  }
  if (body.tripSeed && (typeof body.tripSeed !== "object" || Array.isArray(body.tripSeed))) {
    return json({ error: "tripSeed must be an object" }, 400);
  }
  try {
    const trip = await db.tx<Trip | Response>(async () => {
      // Required mode: only whitelisted, ownership-checked seed fields reach the runner.
      const tripSeed = actor.required
        ? sanitiseTripSeed(actor.user, body.pipeline ?? "booking", body.tripSeed)
        : body.tripSeed;
      if (tripSeed instanceof Response) return tripSeed;
      // Required mode: prices come only from the server's own quotes.
      if (actor.required && tripSeed) delete (tripSeed as { bookings?: unknown }).bookings;
      const trip = await startTrip(body.prompt!.trim(), {
        initiatorId: actorIdFor(actor, body.actorId),
        pipeline: body.pipeline,
        tripSeed: tripSeed as never,
        deterministic: body.deterministic,
        strict: body.strict,
      });
      const reason = cleanJustification(body.justification);
      if (reason) recordJustification(trip, reason, trip.ownerId, evaluateTripPolicy(trip));
      return trip;
    });
    if (trip instanceof Response) return trip;
    return json({ trip });
  } catch (e) {
    if (e instanceof ContractViolationError) {
      return json({ error: e.message, stage: e.stage, check: e.check }, 422);
    }
    if (e instanceof ApprovalRoutingError) return json({ error: e.message, code: e.code }, 409);
    const message = (e as Error).message;
    if (actor.required && /no valid on-behalf grant/.test(message)) return json({ error: message }, 403);
    return json({ error: message }, 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
