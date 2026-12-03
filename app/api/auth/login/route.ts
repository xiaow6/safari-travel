/**
 * POST /api/auth/login  Body: { email, password }
 * One generic failure message for unknown accounts and wrong passwords;
 * repeated failures are throttled per account and per client.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { appendAudit, db } from "@/lib/db/store";
import { verifyAgainstDummy, verifyPassword, MAX_PASSWORD_LENGTH } from "@/lib/auth/password";
import { createSession, publicUser, sessionCookie } from "@/lib/auth/session";
import { crossSiteRejected } from "@/lib/auth/access";
import { clearAccountFailures, loginBlockedFor, loginKeys, recordLoginFailure } from "@/lib/auth/rate-limit";
import { getAuthMode } from "@/lib/server/config";

export const runtime = "nodejs";

const INVALID = "Invalid email or password.";

function clientKey(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip")?.trim() || "local";
}

export async function POST(req: Request) {
  ensureBooted();
  if (crossSiteRejected(req)) return Response.json({ error: "Cross-site request rejected." }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || !password || email.length > 320 || password.length > MAX_PASSWORD_LENGTH) {
    return Response.json({ error: INVALID }, { status: 400 });
  }

  const keys = loginKeys(email, clientKey(req));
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
