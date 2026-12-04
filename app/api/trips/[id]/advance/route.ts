/**
 * POST /api/trips/{id}/advance
 * Body: { opKey: string, note?: string, args?: object, justification?: string }
 *
 * Submitting a plan (opKey "confirm-plan") whose cart is outside travel policy
 * needs a justification of at least 10 characters (body.justification or
 * args.justification) → 422 code "policy_justification_required" otherwise.
 * The runner checks and stores the reason before the approve stage runs, so
 * the approver's stage output includes it.
 *
 * A blocked destination (organisation's restricted destinations, R13) refuses
 * confirm-plan → 409 code "destination_blocked" with `destination`.
 *
 * opKey "requote" (plan, approve, self-confirm, finance-approve; trip owner
 * only, also while an approver holds the gate) replaces lapsed quotes with the
 * same suppliers' current offers and keeps the stage → 409 code
 * "no_expired_quotes" or "requote_unavailable" when it cannot.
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
import { DestinationBlockedError, JustificationRequiredError } from "@/lib/policy";
import { RequoteError } from "@/lib/providers/requote";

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
    // The runner checks the out-of-policy reason at confirm-plan.
    const trip = await db.tx(() =>
      advanceTrip(id, body.opKey!, {
        actorId,
        justification: typeof body.justification === "string" ? body.justification : undefined,
        expectedStage: body.expectedStage,
        expectedApprovalRound: body.expectedApprovalRound,
        note: body.note,
        args: body.args,
        ...pipelineFlags(actor, body),
      }),
    );
    return json({ trip });
  } catch (e) {
    if (e instanceof JustificationRequiredError) {
      return json({ error: e.message, code: e.code, policy: e.evaluation }, 422);
    }
    if (e instanceof DestinationBlockedError) return json({ error: e.message, code: e.code, destination: e.notice }, 409);
    if (e instanceof RequoteError) return json({ error: e.message, code: e.code }, 409);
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
