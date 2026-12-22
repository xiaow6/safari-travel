/**
 * GET /api/auth/oidc/start[?next=/path][&email=hint] → 303 to the identity provider.
 * See lib/auth/oidc/flow.ts. Errors: 303 /?signin_error=<code>.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { handleStart } from "@/lib/auth/oidc";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  return handleStart(req);
}
