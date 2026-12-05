/**
 * GET /api/profile/preferences
 *   → { preferences: { role, firstRun: { <role>: { dismissed, opened[], updatedAt } } } }
 * PUT /api/profile/preferences
 *   { firstRun: { <role>: { dismissed?: boolean, opened?: string[] } | null } }
 *   → the same shape as GET. Merges per role; null clears a role. Strict:
 *   unknown keys or roles, step ids outside [a-z0-9-]{1,32}, more than 20
 *   steps or repeats → 400 code "invalid_preferences" with `field`; a body
 *   over 4 KB → 413.
 * The signed-in person's own preferences only (demo sign-in: ?actorId= /
 * body.actorId, as /api/profile). Non-sensitive interface state.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { requireActor } from "@/lib/auth/access";
import { json, profileErrorResponse, selfFor } from "@/lib/profile/http";
import { applyPreferencesPatch, parsePreferencesPatch, PREFERENCES_MAX_BYTES, preferencesView } from "@/lib/profile/preferences";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const self = selfFor(ctx, new URL(req.url).searchParams.get("actorId") ?? undefined);
  if (self instanceof Response) return self;
  return json({ preferences: preferencesView(self) });
}

export async function PUT(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const text = await req.text().catch(() => "");
  if (Buffer.byteLength(text, "utf8") > PREFERENCES_MAX_BYTES) return json({ error: "Preferences are limited to 4 KB.", code: "too_large" }, 413);
  let body: unknown;
  try { body = text ? JSON.parse(text) : {}; } catch { return json({ error: "Request body must be JSON." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Request body must be a JSON object." }, 400);
  const { actorId, ...fields } = body as Record<string, unknown>;
  const self = selfFor(ctx, actorId);
  if (self instanceof Response) return self;
  try {
    const patch = parsePreferencesPatch(fields);
    if (!patch.firstRun || !Object.keys(patch.firstRun).length) return json({ error: "Nothing to change." }, 400);
    return await db.tx(() => json({ preferences: applyPreferencesPatch(self, patch) }));
  } catch (error) {
    return profileErrorResponse(error);
  }
}
