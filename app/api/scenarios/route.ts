/**
 * GET /api/scenarios
 * Returns the demo scenario catalogue (Quick-Start tile data).
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor } from "@/lib/auth/access";
import { SCENARIOS } from "@/lib/pipeline/scenarios";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  return Response.json({ scenarios: SCENARIOS });
}
