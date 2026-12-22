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
 * Change and cancellation of a booked trip (R14, simulated): opKey
 * "request-change" or "request-cancellation" at distribute / done, trip owner
 * only, args { reason, startDate?, endDate? } or { reason, legIndex, offerId }
 * → the trip goes to approve with a new round and trip.changeRequests gains a
 * pending entry. The approver then uses approve / decline (finance-approve /
 * finance-decline on a dual route). Refusals → ChangeRequestError codes:
 * 409 change_not_allowed, change_pending, change_unavailable, offer_*;
 * 400 change_invalid; 422 reason_required.
 *
 * Stale actions: when body.expectedStage or body.expectedApprovalRound no
 * longer match the trip (someone already decided, e.g. in another tab) →
 * 409 { code: "stale_action", stage, status, approvalRound, decision } where
 * decision is the latest recorded decision { stepId, round, decision,
 * approverId, approverName, decidedAt, note } or null. Checked before the
 * access refusal, for anyone who can see the trip.
 *
 * Applies a stage operation (confirm, approve, decline, confirm-cart, …),
 * advances the pipeline, runs the next stage's AI, and auto-cascades as far as
 * the runner allows. Returns the updated Trip.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, advanceDenied, canViewTrip, notFoundTrip, orgTrip, pipelineFlags, requireActor, tripAccess } from "@/lib/auth/access";
import type { Trip } from "@/lib/db/schema";
import { db } from "@/lib/db/store";
import { advanceTrip } from "@/lib/pipeline/runner";
import { ChangeRequestError } from "@/lib/pipeline/changes";
import { ContractViolationError } from "@/lib/pipeline/contract-check";
import { ApprovalRoutingError } from "@/lib/org/approval-policy";
import { routingErrorBody } from "@/lib/pipeline/approval";
import { DestinationBlockedError, JustificationRequiredError } from "@/lib/policy";
import { RequoteError } from "@/lib/providers/requote";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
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
  if (actor.required) {
    const existing = orgTrip(actor.user, id);
    if (!existing || !canViewTrip(actor.user, existing)) return notFoundTrip();
    // A decision made elsewhere first, so the page can say "already declined by …".
    // Only for people who may read the decision anyway: a traveller-only viewer
    // must not learn the approver, the decision or the note this way.
    const stale = tripAccess(actor.user, existing) === "full" ? staleAction(existing, body) : null;
    if (stale) return stale;
    const denied = advanceDenied(actor.user, existing);
    if (denied) return denied;
  }
  if (!body?.opKey || typeof body.opKey !== "string") {
    return json({ error: "opKey required" }, 400);
  }
  if (!actor.required) {
    const existing = db.state.trips.find((trip) => trip.id === id);
    const stale = existing && staleAction(existing, body);
    if (stale) return stale;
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
    // BriefEditError (update-brief, round 12) is one, and names the field: { error, code: "invalid_brief", field }.
    if (e instanceof ChangeRequestError) return json({ error: e.message, code: e.code, ...("field" in e ? { field: (e as { field: string }).field } : {}) }, e.status);
    if (e instanceof ContractViolationError) {
      return json({ error: e.message, stage: e.stage, check: e.check }, 422);
    }
    if (e instanceof ApprovalRoutingError) return json(routingErrorBody(e), 409);
    const message = (e as Error).message;
    if (/trip not found/i.test(message)) return json({ error: message }, 404);
    if (/actor not allowed/i.test(message)) return json({ error: message }, 403);
    if (/not allowed|terminal stage|cannot advance/i.test(message)) return json({ error: message }, 409);
    return json({ error: message }, 500);
  }
}

function staleAction(trip: Trip, body: { expectedStage?: unknown; expectedApprovalRound?: unknown } | null): Response | null {
  const stage = trip.stage ?? "plan";
  const round = trip.approvalWorkflow?.round ?? 1;
  const staleStage = typeof body?.expectedStage === "string" && body.expectedStage !== "" && body.expectedStage !== stage;
  const staleRound = typeof body?.expectedApprovalRound === "number" && body.expectedApprovalRound !== round;
  if (!staleStage && !staleRound) return null;
  const latest = trip.approvals.at(-1);
  const approver = latest && db.state.users.find((user) => user.id === latest.approverId);
  const decision = latest ? {
    stepId: latest.stepId,
    round: latest.round ?? 1,
    decision: latest.decision,
    approverId: latest.approverId,
    approverName: approver ? `${approver.firstName} ${approver.lastName}` : latest.approverId,
    decidedAt: latest.decidedAt,
    note: latest.note ?? null,
  } : null;
  return json({
    error: decision
      ? `This trip has moved on: ${decision.decision === "decline" ? "declined" : "approved"} by ${decision.approverName}. Reload to see its current state.`
      : `This trip has moved on to ${stage}. Reload to see its current state.`,
    code: "stale_action",
    stage,
    status: trip.status,
    approvalRound: round,
    decision,
  }, 409);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
