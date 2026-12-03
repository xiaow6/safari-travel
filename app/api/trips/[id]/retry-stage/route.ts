/**
 * POST /api/trips/{id}/retry-stage
 *
 * Re-runs the AI for the trip's CURRENT stage without changing the stage —
 * used to recover from a GLM hiccup that left an empty or contract-violating
 * bubble. Returns the updated Trip with a fresh stageOutput appended.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { getStage, runStageAI } from "@/lib/pipeline/runner";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id, { operate: true });
  if (denied) return denied;
  try {
    const trip = await db.tx(async () => {
      const t = db.state.trips.find((x) => x.id === id);
      if (!t) throw new Error(`trip not found: ${id}`);
      const stage = getStage((t.stage ?? "plan") as never);
      if (!stage) throw new Error(`no AI stage to retry (stage=${t.stage})`);
      await runStageAI(t, stage, t.ownerId);
      t.updatedAt = new Date().toISOString();
      return t;
    });
    return json({ trip });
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
