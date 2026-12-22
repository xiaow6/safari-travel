/**
 * POST /api/admin/users/{id}/reactivate
 * Restores sign-in with the person's existing password, if any. Sessions
 * revoked at deactivation stay revoked.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import {
  auditAdmin, badRequest, conflict, findOrgUser, json, readObject, requireAdmin, unknownKey, userNotFound,
} from "@/lib/auth/admin";
import { adminUserRow as adminUserView } from "@/lib/org/identity";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, []);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);

  return db.tx(() => {
    const user = findOrgUser(admin.orgId, id);
    if (!user) return userNotFound();
    if (!user.deactivatedAt) return conflict("This user is already active.", "already_active");
    const deactivatedAt = user.deactivatedAt;
    delete user.deactivatedAt;
    auditAdmin(admin, "admin:user:reactivate", "user", user.id, { deactivatedAt });
    return json({ user: adminUserView(user) });
  });
}
