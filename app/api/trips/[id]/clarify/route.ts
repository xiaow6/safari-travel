/**
 * POST /api/trips/{id}/clarify
 * Body: { reply: string }
 *
 * Feeds the user's reply into the multi-turn BRIEF parser. The trip either
 * gets another clarifying question (brief.status stays "needs-clarification")
 * or becomes "complete" and the PLAN stage runs. Returns the updated Trip.
 * A trip whose brief is not waiting for an answer → 409 code
 * "not_awaiting_clarification".
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { pipelineFlags, requireActor, tripAccessDenied } from "@/lib/auth/access";
import { repairTravellers } from "@/lib/auth/travellers";
import { db } from "@/lib/db/store";
import { clarifyTrip, NotAwaitingClarificationError } from "@/lib/pipeline/runner";
import { ContractViolationError } from "@/lib/pipeline/contract-check";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id, { operate: true });
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as {
    reply?: string;
    deterministic?: boolean;
    strict?: boolean;
  } | null;
  if (!body?.reply || typeof body.reply !== "string") {
    return json({ error: "reply required" }, 400);
  }
  try {
    const trip = await db.tx(async () => {
      const updated = await clarifyTrip(id, body.reply!, pipelineFlags(actor, body));
      // The runner may add colleagues for a party size; keep them usable.
      if (actor.required) repairTravellers(updated);
      return updated;
    });
    return json({ trip });
  } catch (e) {
    if (e instanceof NotAwaitingClarificationError) return json({ error: e.message, code: e.code }, 409);
    if (/trip not found/i.test((e as Error).message)) return json({ error: (e as Error).message }, 404);
    if (e instanceof ContractViolationError) {
      return json({ error: e.message, stage: e.stage, check: e.check }, 422);
    }
    return json({ error: (e as Error).message }, 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
