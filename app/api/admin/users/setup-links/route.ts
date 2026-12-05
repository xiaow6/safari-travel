/**
 * POST /api/admin/users/setup-links  { userIds: [id, …] }   (at most 100)
 *   Issues a one-time password-setup link (72 hours) for each person named,
 *   as POST /api/admin/users/{id}/invite does, for example after an import.
 *   Any earlier unused link of a person stops working. No email is sent.
 *   → 201 { links: [{ userId, email, inviteId, url, path, expiresAt }],
 *           skipped: [{ userId, reason: "not_found" | "user_deactivated" }] }
 * Administrators only, SAFIRI_AUTH_MODE=required only. Each link is audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { issueSetupToken } from "@/lib/auth/setup-token";
import { auditAdmin, badRequest, findOrgUser, json, readObject, requireAdmin, unknownKey } from "@/lib/auth/admin";

export const runtime = "nodejs";

const MAX_USERS = 100;

function publicOrigin(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host")?.split(",")[0].trim() || req.headers.get("host") || url.host;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() || url.protocol.replace(":", "");
  return `${proto === "https" ? "https" : "http"}://${host}`;
}

export async function POST(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, ["userIds"]);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);
  const ids = body.userIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_USERS || ids.some((id) => typeof id !== "string")) {
    return badRequest(`userIds must be a list of 1–${MAX_USERS} user ids.`, "userIds");
  }
  const unique = [...new Set(ids as string[])];
  const origin = publicOrigin(req);
  return db.tx(() => {
    const links: Array<Record<string, string>> = [];
    const skipped: Array<{ userId: string; reason: string }> = [];
    for (const id of unique) {
      const user = findOrgUser(admin.orgId, id);
      if (!user) { skipped.push({ userId: id, reason: "not_found" }); continue; }
      if (user.deactivatedAt) { skipped.push({ userId: id, reason: "user_deactivated" }); continue; }
      const { token, record } = issueSetupToken(user, admin.id);
      auditAdmin(admin, "admin:user:invite", "user", user.id, { inviteId: record.id, expiresAt: record.expiresAt, bulk: true });
      const path = `/set-password#token=${token}`;
      links.push({ userId: user.id, email: user.email, inviteId: record.id, url: `${origin}${path}`, path, expiresAt: record.expiresAt });
    }
    return json({ links, skipped }, links.length ? 201 : 200);
  });
}
