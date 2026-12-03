/**
 * POST /api/collect/{token}/ocr
 * Body: { image: string }   // data:image/*;base64,…
 *
 * Demo mode returns labelled fixed fields without analysing the photo or
 * contacting a provider. Vision OCR requires explicit live mode. Moves a
 * successful session to "review" and returns its source for the UI.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { runOcr } from "@/lib/collect/sessions";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  ensureBooted();
  const { token } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { image?: string } | null;
  if (!body?.image || typeof body.image !== "string") {
    return json({ error: "image required" }, 400);
  }
  try {
    const result = await db.tx(() => runOcr(token, body.image!));
    if (!result.ok) return json({ error: result.error }, result.error === "vision_unavailable" ? 503 : 404);
    return json({ extracted: result.extracted, source: result.source, simulated: result.simulated, notice: result.notice });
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
