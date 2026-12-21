/**
 * GET    /api/admin/cost-centres/{id}  { costCentre }
 * PATCH  /api/admin/cost-centres/{id}
 *   { updatedAt (as loaded; 409 settings_changed { current } when it no longer matches),
 *     code?, name? (null clears), ownerId? (null clears), budgetZarFy?, fiscalYear? }
 *   → { costCentre, changed: string[] }
 * DELETE /api/admin/cost-centres/{id}  → { deleted }; 409 cost_centre_in_use
 *   while a person or trip still refers to it.
 * Another organisation's cost centre answers 404. Administrators only,
 * SAFIRI_AUTH_MODE=required only. Audited (admin:cost-centre:update, :delete).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { costCentreView, deleteCostCentre, findCostCentre, updateCostCentre, type CentreResult } from "@/lib/org/cost-centres";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };
const answer = (result: CentreResult) => ("response" in result ? result.response : json(result.body, result.status));

export async function GET(req: Request, ctx: Params) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const centre = findCostCentre(admin.orgId, (await ctx.params).id);
  return centre ? json({ costCentre: costCentreView(centre) }) : json({ error: "cost centre not found" }, 404);
}

export async function PATCH(req: Request, ctx: Params) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => answer(updateCostCentre(admin, id, body)));
}

export async function DELETE(req: Request, ctx: Params) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  return db.tx(() => answer(deleteCostCentre(admin, id)));
}
