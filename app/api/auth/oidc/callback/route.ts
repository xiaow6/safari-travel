/**
 * GET /api/auth/oidc/callback?code&state → 303 to `next` with the session cookie,
 * or 303 /?signin_error=<code> (lib/auth/oidc/flow.ts SIGN_IN_ERRORS). Only an existing,
 * active person with the provider-verified e-mail is signed in; no account is created.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { handleCallback } from "@/lib/auth/oidc";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  return handleCallback(req);
}
