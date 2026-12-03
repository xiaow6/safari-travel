/**
 * GET /api/scenarios
 * Returns the demo scenario catalogue (Quick-Start tile data).
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { SCENARIOS } from "@/lib/pipeline/scenarios";

export const runtime = "nodejs";

export async function GET() {
  ensureBooted();
  return Response.json({ scenarios: SCENARIOS });
}
