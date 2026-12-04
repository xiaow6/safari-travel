/**
 * POST /api/collect/{token}/submit
 * Body: { fields: PassportFields, dietary?: string, seatPreference?: string,
 *         acceptNotice?: string }
 *
 * Traveller confirms the (possibly edited) fields. Writes them to their own
 * traveller profile (encrypted protected fields) and marks the session
 * "collected". With real sign-in, acceptNotice must be the current privacy
 * notice version from GET /api/collect/{token} (409 consent_required), and a
 * data key must be configured (503 data_key_missing). 400 invalid_field for
 * a value the profile rejects.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { submitSession } from "@/lib/collect/sessions";
import type { PassportFields, CollectionSession } from "@/lib/db/schema";
import { ProfileError } from "@/lib/profile";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  ensureBooted();
  const { token } = await ctx.params;
  const body = (await req.json().catch(() => null)) as {
    fields?: PassportFields;
    dietary?: string;
    seatPreference?: CollectionSession["seatPreference"];
    acceptNotice?: unknown;
  } | null;
  if (!body?.fields || typeof body.fields !== "object") {
    return json({ error: "fields required" }, 400);
  }
  try {
    const result = await db.tx(() =>
      submitSession(token, body.fields!, {
        dietary: body.dietary,
        seatPreference: body.seatPreference,
        acceptNotice: body.acceptNotice,
      }),
    );
    if (!result.ok) return json({ error: result.error }, 404);
    return json({ ok: true });
  } catch (e) {
    if (e instanceof ProfileError) return json({ error: e.message, code: e.code, ...(e.field ? { field: e.field } : {}) }, e.status);
    return json({ error: (e as Error).message }, 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
