/**
 * POST /api/tasks/{id}/advance
 * Body: { stepKey: string, opKey: string, actorId?: string, note?: string }
 *
 * Applies an operation (defined in lib/patterns/spec.ts) to the current step
 * of a running task. Returns the updated task + trip.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { applyOperation } from "@/lib/patterns/engine";

export const runtime = "nodejs";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  ensureBooted();
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as {
    stepKey?: string;
    opKey?: string;
    actorId?: string;
    note?: string;
  } | null;
  if (!body?.stepKey || !body.opKey) {
    return new Response(JSON.stringify({ error: "stepKey and opKey required" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  try {
    const result = await db.tx(() =>
      applyOperation(id, body.stepKey!, body.opKey!, {
        actorId: body.actorId,
        note: body.note,
      }),
    );
    return Response.json({
      task: result.task,
      trip: result.trip,
      applied: result.appliedOperation,
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
}
