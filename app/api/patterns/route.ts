/**
 * GET /api/patterns
 * Returns the declarative spec for all 6 patterns. The frontend uses this
 * to render the right operations on each step without hardcoding them.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { ALL_PATTERNS } from "@/lib/patterns/spec";

export const runtime = "nodejs";

export async function GET() {
  ensureBooted();
  return Response.json({ patterns: ALL_PATTERNS });
}
