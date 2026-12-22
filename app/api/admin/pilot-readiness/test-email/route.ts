/**
 * POST /api/admin/pilot-readiness/test-email → 202 { queued, to }
 * Queues one test e-mail to the signed-in administrator; the "mail" line of
 * GET /api/admin/pilot-readiness then shows whether it was sent. Audited
 * (admin:test-email:queued). Administrators only, required sign-in only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, requireAdmin } from "@/lib/auth/admin";
import { sendTestEmail } from "@/lib/org/readiness";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json(await db.tx(() => sendTestEmail(admin)), 202);
}
