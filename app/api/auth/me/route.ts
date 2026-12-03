/** GET /api/auth/me — current session user (or null) and the auth mode. */
import { ensureBooted } from "@/lib/server/bootstrap";
import { publicUser, sessionToken, userForToken } from "@/lib/auth/session";
import { getAuthMode } from "@/lib/server/config";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const authMode = getAuthMode();
  const user = userForToken(sessionToken(req));
  const headers = { "Cache-Control": "no-store" };
  if (!user) {
    return Response.json({ authMode, user: null }, { status: authMode === "required" ? 401 : 200, headers });
  }
  return Response.json({ authMode, user: publicUser(user) }, { headers });
}
