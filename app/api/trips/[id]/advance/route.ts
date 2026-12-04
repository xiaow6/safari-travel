/**
 * POST /api/trips/{id}/advance
 * Body: { opKey: string, note?: string, args?: object, justification?: string }
 *
 * Submitting a plan (opKey "confirm-plan") whose cart is outside travel policy
 * needs a justification of at least 10 characters (body.justification or
 * args.justification) → 422 code "policy_justification_required" otherwise.
 * The reason is stored on the trip before the approve stage runs, so the
 * approver's stage output includes it.
 *
 * Applies a stage operation (confirm, approve, decline, confirm-cart, …),
 * advances the pipeline, runs the next stage's AI, and auto-cascades as far as
 * the runner allows. Returns the updated Trip.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, advanceDenied, notFoundTrip, orgTrip, pipelineFlags, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { advanceTrip } from "@/lib/pipeline/runner";
import { ContractViolationError } from "@/lib/pipeline/contract-check";
import { ApprovalRoutingError } from "@/lib/org/approval-policy";
import { assertSubmissionJustified, JustificationRequiredError, recordJustification } from "@/lib/policy";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  if (actor.required) {
    const existing = orgTrip(actor.user, id);
    if (!existing) return notFoundTrip();
    const denied = advanceDenied(actor.user, existing);
    if (denied) return denied;
  }
  const body = (await req.json().catch(() => null)) as {
    opKey?: string;
    note?: string;
    args?: Record<string, unknown>;
    justification?: string;
    actorId?: string;
    expectedStage?: string;
    expectedApprovalRound?: number;
    deterministic?: boolean;
    strict?: boolean;
  } | null;
  if (!body?.opKey || typeof body.opKey !== "string") {
    return json({ error: "opKey required" }, 400);
  }
  try {
    const actorId = actorIdFor(actor, body.actorId);
    const trip = await db.tx(() => {
      const current = db.state.trips.find((t) => t.id === id);
      if (current && current.stage === "plan" && body.opKey === "confirm-plan") {
        const { evaluation, justification } = assertSubmissionJustified(current, body.justification ?? body.args?.justification);
        if (justification) recordJustification(current, justification, actorId ?? current.ownerId, evaluation);
      }
      return advanceTrip(id, body.opKey!, {
        actorId,
        expectedStage: body.expectedStage,
        expectedApprovalRound: body.expectedApprovalRound,
        note: body.note,
        args: body.args,
        ...pipelineFlags(actor, body),
      });
    });
    return json({ trip });
  } catch (e) {
    if (e instanceof JustificationRequiredError) {
      return json({ error: e.message, code: e.code, policy: e.evaluation }, 422);
    }
    if (e instanceof ContractViolationError) {
      return json({ error: e.message, stage: e.stage, check: e.check }, 422);
    }
    if (e instanceof ApprovalRoutingError) return json({ error: e.message, code: e.code }, 409);
    const message = (e as Error).message;
    if (/trip not found/i.test(message)) return json({ error: message }, 404);
    if (/actor not allowed/i.test(message)) return json({ error: message }, 403);
    if (/not allowed|terminal stage|cannot advance/i.test(message)) return json({ error: message }, 409);
    return json({ error: message }, 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
