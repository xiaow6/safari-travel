/**
 * POST /api/collect/{token}/submit
 * Body: { fields: PassportFields, dietary?: string, seatPreference?: string }
 *
 * Traveller confirms the (possibly edited) fields. Persists the passport to
 * their profile and marks the session "collected".
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { submitSession } from "@/lib/collect/sessions";
import type { PassportFields, CollectionSession } from "@/lib/db/schema";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  ensureBooted();
  const { token } = await ctx.params;
  const body = (await req.json().catch(() => null)) as {
    fields?: PassportFields;
    dietary?: string;
    seatPreference?: CollectionSession["seatPreference"];
  } | null;
  if (!body?.fields || typeof body.fields !== "object") {
    return json({ error: "fields required" }, 400);
  }
  try {
    const result = await db.tx(() =>
      submitSession(token, body.fields!, {
        dietary: body.dietary,
        seatPreference: body.seatPreference,
      }),
    );
    if (!result.ok) return json({ error: result.error }, 404);
    return json({ ok: true });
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
