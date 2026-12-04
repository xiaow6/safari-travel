/**
 * GET /api/profile/{userId}
 * - the person themself: same answer as GET /api/profile;
 * - an administrator of the same organisation: completeness, presence flags
 *   and the masked document number, never a protected value (audited as
 *   profile:read);
 * - anyone else in the organisation: 403; another organisation or unknown: 404.
 * Required sign-in mode only (demo mode: 403, use /api/profile?actorId=).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { forbidden, orgUser, requireActor } from "@/lib/auth/access";
import { adminProfileView } from "@/lib/profile";
import { json, ownerResponse } from "@/lib/profile/http";

export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ userId: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  if (!actor.required) return forbidden("Viewing another person's profile requires SAFIRI_AUTH_MODE=required.");
  const { userId } = await ctx.params;
  const subject = orgUser(actor.user, userId);
  if (!subject) return json({ error: "user not found" }, 404);
  if (subject.id === actor.user.id) return json(ownerResponse(subject));
  if (actor.user.role !== "admin") return forbidden("Only administrators can see another person's profile status.");
  return db.tx(() => json({ profile: adminProfileView(actor.user, subject) }));
}
