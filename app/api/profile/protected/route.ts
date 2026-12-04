/**
 * DELETE /api/profile/protected
 * The signed-in person erases their document details, date of birth and
 * emergency contact, and withdraws their acceptance of the privacy notice
 * (saving such details again asks for it again). Copies held on their
 * collection links are cleared too. Bookings already made are not changed.
 * Audited (field names only). Demo sign-in mode: ?actorId=.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { requireActor } from "@/lib/auth/access";
import { eraseProtectedFields } from "@/lib/profile";
import { json, ownerResponse, selfFor } from "@/lib/profile/http";

export const runtime = "nodejs";

export async function DELETE(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const self = selfFor(ctx, new URL(req.url).searchParams.get("actorId") ?? undefined);
  if (self instanceof Response) return self;
  return db.tx(() => {
    const { erased } = eraseProtectedFields(self.id, self);
    return json({ ...ownerResponse(self), erased });
  });
}
