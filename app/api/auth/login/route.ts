/**
 * POST /api/auth/login  Body: { email, password }
 * One generic failure message for unknown accounts and wrong passwords;
 * repeated failures are throttled per account and per client.
 * An organisation may restrict password sign-in to administrators or turn it
 * off for single sign-on (lib/auth/oidc/policy.ts): checked only after the
 * password is right, 403 { error, code: "password_sign_in_off", sso: { label, startUrl } }.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { appendAudit, db } from "@/lib/db/store";
import { verifyAgainstDummy, verifyPassword, MAX_PASSWORD_LENGTH } from "@/lib/auth/password";
import { createSession, publicUser, sessionCookie } from "@/lib/auth/session";
import { crossSiteRejected } from "@/lib/auth/access";
import { clearAccountFailures, clientKeyFor, loginBlockedFor, loginKeys, recordLoginFailure } from "@/lib/auth/rate-limit";
import { getAuthMode } from "@/lib/server/config";
import { PASSWORD_OFF_MESSAGE, passwordSignInAllowed, ssoStatus } from "@/lib/auth/oidc";

export const runtime = "nodejs";

const INVALID = "Invalid email or password.";

export async function POST(req: Request) {
  ensureBooted();
  if (crossSiteRejected(req)) return Response.json({ error: "Cross-site request rejected." }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || !password || email.length > 320 || password.length > MAX_PASSWORD_LENGTH) {
    return Response.json({ error: INVALID }, { status: 400 });
  }

  const keys = loginKeys(email, clientKeyFor(req));
  const wait = loginBlockedFor(keys);
  if (wait > 0) {
    return Response.json({ error: "Too many sign-in attempts. Try again later." }, { status: 429, headers: { "Retry-After": String(wait) } });
  }

  const user = db.state.users.find((candidate) => candidate.email.toLowerCase() === email);
  const credential = user && (db.state.credentials ?? []).find((candidate) => candidate.userId === user.id);
  const ok = credential ? await verifyPassword(password, credential.passwordHash) : await verifyAgainstDummy(password);
  // Deactivated accounts fail like a wrong password, after the same work.
  if (!ok || !user || user.deactivatedAt) {
    recordLoginFailure(keys);
    return Response.json({ error: INVALID }, { status: 401 });
  }
  clearAccountFailures(keys);
  if (!passwordSignInAllowed(user)) {
    const sso = ssoStatus();
    return Response.json({ error: PASSWORD_OFF_MESSAGE, code: "password_sign_in_off", sso: { label: sso.enabled ? sso.config.label : null, startUrl: "/api/auth/oidc/start" } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const session = await db.tx(() => {
    const created = createSession(user.id);
    appendAudit({
      orgId: user.orgId,
      actorId: user.id,
      actorKind: "human",
      action: "auth:login",
      subjectKind: "user",
      subjectId: user.id,
      payload: {},
    });
    return created;
  });
  return Response.json(
    { user: publicUser(user), authMode: getAuthMode(), expiresAt: session.expiresAt.toISOString() },
    { headers: { "Set-Cookie": sessionCookie(session.token, session.expiresAt), "Cache-Control": "no-store" } },
  );
}
