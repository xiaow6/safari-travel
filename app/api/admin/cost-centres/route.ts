/**
 * GET  /api/admin/cost-centres
 *      { costCentres: [CostCentreView] } — the organisation's cost centres by code.
 * POST /api/admin/cost-centres  { code, budgetZarFy, name?, ownerId?, fiscalYear? }
 *      → 201 { costCentre }; 409 code_taken.
 * CostCentreView: { id, code, name, ownerId, ownerName, fiscalYear,
 *   budgetZarFy, spentZarFy (from bookings, read-only), remainingZarFy,
 *   utilisation (0–1+, null without a budget), people (active), inUse
 *   { people, trips }, updatedAt, updatedBy }.
 * Administrators only, SAFIRI_AUTH_MODE=required only. Audited
 * (admin:cost-centre:create).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { createCostCentre, listCostCentres } from "@/lib/org/cost-centres";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json({ costCentres: listCostCentres(admin.orgId) });
}

export async function POST(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => {
    const result = createCostCentre(admin, body);
    if ("response" in result) return result.response;
    return json(result.body, result.status);
  });
}
