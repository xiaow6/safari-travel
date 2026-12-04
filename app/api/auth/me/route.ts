/**
 * GET /api/auth/me — current session user (or null) and the auth mode.
 * Always 200: "nobody is signed in" is a normal answer for this probe, so the
 * sign-in page does not log a failed request. Business routes still answer 401.
 *
 * Signed in, it also says what the UI may offer (the server still checks):
 *   actsFor    [{ userId, firstName, lastName, validUntil }] — valid on-behalf
 *              grants: the person may book and claim for these colleagues.
 *   scenarios  [{ id, allowed: true } | { id, allowed: false, status, reason }]
 *              — Hub scenarios POST /api/trips/start would accept from them
 *              (all allowed in demo sign-in mode).
 *   profile    { complete, missing[], consentCurrent } — traveller profile status.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { publicUser, sessionToken, userForToken } from "@/lib/auth/session";
import { actsFor, profileStatus, scenarioStarts } from "@/lib/auth/capabilities";
import { getAuthMode } from "@/lib/server/config";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const authMode = getAuthMode();
  const user = userForToken(sessionToken(req));
  const headers = { "Cache-Control": "no-store" };
  if (!user) {
    return Response.json({ authMode, user: null }, { headers });
  }
  return Response.json({
    authMode,
    user: publicUser(user),
    actsFor: actsFor(user),
    scenarios: await scenarioStarts(user, authMode === "required"),
    profile: profileStatus(user),
  }, { headers });
}
