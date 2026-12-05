/**
 * POST /api/auth/logout — revokes the server session and clears the cookie.
 *   Body (optional): { everywhere: true } ends every session of the signed-in
 *   person (all browsers and devices) → { ok: true, ended: <number> }.
 *   Without a valid session, everywhere is ignored and only the cookie is cleared.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { appendAudit, db } from "@/lib/db/store";
import { clearedSessionCookie, revokeSession, revokeUserSessions, sessionToken, userForToken } from "@/lib/auth/session";
import { crossSiteRejected } from "@/lib/auth/access";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  if (crossSiteRejected(req)) return Response.json({ error: "Cross-site request rejected." }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { everywhere?: unknown } | null;
  const everywhere = body?.everywhere === true;
  const token = sessionToken(req);
  let ended = 0;
  if (token) {
    const user = userForToken(token);
    await db.tx(() => {
      revokeSession(token);
      ended = 1;
      if (user && everywhere) ended += revokeUserSessions(user.id);
      if (user) {
        appendAudit({
          orgId: user.orgId,
          actorId: user.id,
          actorKind: "human",
          action: everywhere ? "auth:logout-everywhere" : "auth:logout",
          subjectKind: "user",
          subjectId: user.id,
          payload: everywhere ? { sessionsEnded: ended } : {},
        });
      }
    });
    if (!user) ended = 0;
  }
  return Response.json({ ok: true, ...(everywhere ? { ended } : {}) }, { headers: { "Set-Cookie": clearedSessionCookie(), "Cache-Control": "no-store" } });
}
