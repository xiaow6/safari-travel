/**
 * GET /api/collect/{token}
 *
 * Public (token-gated) context for the traveller's mobile collection page:
 * who they are, which trip, current status, and any fields already extracted.
 * Scanned fields wait encrypted until submit; a scan left unconfirmed for
 * 24 hours is cleared and the link starts again from "pending".
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { sessionContext } from "@/lib/collect/sessions";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  ensureBooted();
  const { token } = await ctx.params;
  // In a transaction: opening a link clears a scan abandoned for too long.
  const context = await db.tx(() => sessionContext(token));
  if (!context) return json({ error: "invalid or expired link" }, 404);
  return json({ context });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
