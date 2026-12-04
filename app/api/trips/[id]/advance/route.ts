/**
 * POST /api/trips/{id}/advance
 * Body: { opKey: string, note?: string, args?: object }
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
    const trip = await db.tx(() =>
      advanceTrip(id, body.opKey!, {
        actorId: actorIdFor(actor, body.actorId),
        expectedStage: body.expectedStage,
        expectedApprovalRound: body.expectedApprovalRound,
        note: body.note,
        args: body.args,
        ...pipelineFlags(actor, body),
      }),
    );
    return json({ trip });
  } catch (e) {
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
