/**
 * GET /api/stages
 * Returns all StageSpec entries for both pipelines. The frontend uses this to
 * look up the current stage's operations + humanView without round-tripping
 * per advance.
 *
 * Strips the heavy promptTemplate / inputSchema fields — those are only
 * needed server-side.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor } from "@/lib/auth/access";
import { ALL_STAGES } from "@/lib/pipeline/stages";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const slim = Object.fromEntries(
    Object.entries(ALL_STAGES).map(([k, s]) => [
      k,
      {
        key: s.key,
        title: s.title,
        persona: s.persona,
        humanView: s.humanView,
        operations: s.operations.map((o) => ({
          key: o.key,
          label: o.label,
          tone: o.tone,
        })),
        tripStatusOnEnter: s.tripStatusOnEnter,
        tripStatusOnComplete: s.tripStatusOnComplete,
        nextStage: s.nextStage,
      },
    ]),
  );
  return Response.json({ stages: slim });
}
