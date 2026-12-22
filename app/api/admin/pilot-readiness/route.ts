/**
 * GET /api/admin/pilot-readiness
 * → { generatedAt, ready, counts { ok, warning, action, unknown },
 *     checks: [{ id, title, status: "ok"|"warning"|"action"|"unknown", detail, action | null,
 *                people?: [{ id, name, reason }], count? }] }
 * Read-only. Lines: sign-in, mail, backups, public-url, data-key,
 * privacy-notice, approvers, base-city, travel-desk (lib/org/readiness.ts).
 * Administrators only, required sign-in only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { json, requireAdmin } from "@/lib/auth/admin";
import { pilotReadiness } from "@/lib/org/readiness";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json(await pilotReadiness(admin));
}
