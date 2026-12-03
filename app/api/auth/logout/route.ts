/** POST /api/auth/logout — revokes the server session and clears the cookie. */
import { ensureBooted } from "@/lib/server/bootstrap";
import { appendAudit, db } from "@/lib/db/store";
import { clearedSessionCookie, revokeSession, sessionToken, userForToken } from "@/lib/auth/session";
import { crossSiteRejected } from "@/lib/auth/access";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  if (crossSiteRejected(req)) return Response.json({ error: "Cross-site request rejected." }, { status: 403 });
  const token = sessionToken(req);
  if (token) {
    const user = userForToken(token);
    await db.tx(() => {
      revokeSession(token);
      if (user) {
        appendAudit({
          orgId: user.orgId,
          actorId: user.id,
          actorKind: "human",
          action: "auth:logout",
          subjectKind: "user",
          subjectId: user.id,
          payload: {},
        });
      }
    });
  }
  return Response.json({ ok: true }, { headers: { "Set-Cookie": clearedSessionCookie(), "Cache-Control": "no-store" } });
}
