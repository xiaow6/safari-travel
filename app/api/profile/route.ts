/**
 * GET /api/profile   The signed-in person's own traveller profile, protected
 *                    fields in clear (only ever to the person themself), the
 *                    privacy notice and whether a data key is configured.
 * PUT /api/profile   Partial update; a field set to null is cleared.
 *   { legalName?: { givenNames, surname }, document?: { type, country,
 *     expiresOn, number? }, dateOfBirth?, nationality?, mobile?,
 *     emergencyContact?: { name, relationship, phone }, seatPreference?,
 *     mealPreference?, frequentFlyer?: [{ airline, number }], acceptNotice? }
 *   Storing document number, date of birth or emergency contact needs the
 *   current notice accepted (now or earlier; 409 consent_required) and, with
 *   real sign-in, SAFIRI_DATA_KEY (503 data_key_missing). Every write audited.
 * Demo sign-in mode: the role named by ?actorId= / body.actorId.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { requireActor } from "@/lib/auth/access";
import { applyProfilePatch, parseProfilePatch } from "@/lib/profile";
import { json, ownerResponse, profileErrorResponse, readObject, selfFor } from "@/lib/profile/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const self = selfFor(ctx, new URL(req.url).searchParams.get("actorId") ?? undefined);
  if (self instanceof Response) return self;
  return json(ownerResponse(self));
}

export async function PUT(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const { actorId, ...fields } = body;
  const self = selfFor(ctx, actorId);
  if (self instanceof Response) return self;
  try {
    const patch = parseProfilePatch(fields);
    if (Object.keys(patch).length === 0) return json({ error: "Nothing to change." }, 400);
    return await db.tx(() => {
      const { changed } = applyProfilePatch(self.id, self, patch);
      return json({ ...ownerResponse(self), changed });
    });
  } catch (error) {
    return profileErrorResponse(error);
  }
}
