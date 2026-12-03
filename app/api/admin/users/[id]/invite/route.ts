/**
 * POST /api/admin/users/{id}/invite
 * Issues a one-time password-setup link (72 hours) and returns it to the
 * administrator to pass on; no email is sent. Any earlier unused link for the
 * person stops working. Also serves as a password reset.
 * The token sits in the URL fragment, so it never reaches server logs; the
 * /set-password page posts it to POST /api/auth/set-password.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { issueSetupToken } from "@/lib/auth/setup-token";
import {
  auditAdmin, badRequest, conflict, findOrgUser, json, readObject, requireAdmin, unknownKey, userNotFound,
} from "@/lib/auth/admin";

export const runtime = "nodejs";

function publicOrigin(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host")?.split(",")[0].trim() || req.headers.get("host") || url.host;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() || url.protocol.replace(":", "");
  return `${proto === "https" ? "https" : "http"}://${host}`;
}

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
    if (user.deactivatedAt) return conflict("Reactivate this user before issuing a setup link.", "user_deactivated");
    const { token, record } = issueSetupToken(user, admin.id);
    auditAdmin(admin, "admin:user:invite", "user", user.id, { inviteId: record.id, expiresAt: record.expiresAt });
    const path = `/set-password#token=${token}`;
    return json({ inviteId: record.id, url: `${publicOrigin(req)}${path}`, path, expiresAt: record.expiresAt }, 201);
  });
}
