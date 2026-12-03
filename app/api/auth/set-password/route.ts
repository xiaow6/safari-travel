/**
 * POST /api/auth/set-password  Body: { token, password }
 * Redeems a one-time setup link issued by an administrator. The link works
 * once; the person's existing sessions end and they sign in normally.
 * Unavailable (403) in SAFIRI_AUTH_MODE=demo.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { appendAudit, db } from "@/lib/db/store";
import { hashPassword, validateNewPassword } from "@/lib/auth/password";
import { revokeUserSessions } from "@/lib/auth/session";
import { usableSetupToken } from "@/lib/auth/setup-token";
import { crossSiteRejected, forbidden } from "@/lib/auth/access";
import { getAuthMode } from "@/lib/server/config";

export const runtime = "nodejs";

const INVALID_LINK = "This setup link is invalid, already used or expired. Ask an administrator for a new one.";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  ensureBooted();
  if (getAuthMode() !== "required") return forbidden("Password setup requires SAFIRI_AUTH_MODE=required.");
  if (crossSiteRejected(req)) return forbidden("Cross-site request rejected.");
  const body = (await req.json().catch(() => null)) as { token?: unknown; password?: unknown } | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Request body must be a JSON object." }, 400);
  if (Object.keys(body).some((key) => key !== "token" && key !== "password")) return json({ error: "Only token and password are accepted." }, 400);
  if (typeof body.password !== "string") return json({ error: "password must be a string.", field: "password" }, 400);
  const problem = validateNewPassword(body.password);
  if (problem) return json({ error: problem, field: "password" }, 400);
  if (!usableSetupToken(body.token)) return json({ error: INVALID_LINK }, 400);

  const passwordHash = await hashPassword(body.password);
  return db.tx(() => {
    // Re-check inside the transaction: two concurrent redemptions, one winner.
    const record = usableSetupToken(body.token);
    const user = record && db.state.users.find((candidate) => candidate.id === record.userId && candidate.orgId === record.orgId);
    if (!record || !user || user.deactivatedAt) return json({ error: INVALID_LINK }, 400);
    const now = new Date().toISOString();
    record.usedAt = now;
    db.state.credentials = (db.state.credentials ?? []).filter((credential) => credential.userId !== user.id);
    db.state.credentials.push({ userId: user.id, passwordHash, updatedAt: now });
    revokeUserSessions(user.id);
    appendAudit({
      orgId: user.orgId, actorId: user.id, actorKind: "human", action: "auth:password-set",
      subjectKind: "user", subjectId: user.id, payload: { via: "setup-link", inviteId: record.id },
    });
    return json({ ok: true });
  });
}
