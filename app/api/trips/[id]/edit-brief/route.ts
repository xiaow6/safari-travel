/**
 * POST /api/trips/{id}/edit-brief
 * Body: { question?: string }
 *
 * Re-opens a completed brief for editing (only valid while stage === "plan").
 * Flips brief.status back to "needs-clarification" with a free-form prompt so
 * the user can correct destination/dates/travellers before PLAN re-runs.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { openBriefEdit } from "@/lib/pipeline/runner";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { question?: string } | null;
  try {
    const trip = await db.tx(() => openBriefEdit(id, body?.question));
    return json({ trip });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
