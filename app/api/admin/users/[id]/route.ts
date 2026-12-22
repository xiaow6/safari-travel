/**
 * GET   /api/admin/users/{id}
 * PATCH /api/admin/users/{id}  { role?, managerId? (id | null), department?,
 *       costCentreId?, tier?, firstName?, lastName?, baseCity? (IATA city code
 *       or a known city name; null clears), travelDesk? (true grants the
 *       travel desk permission, false withdraws it; audited
 *       admin:travel-desk:grant / revoke) }
 * Users carry baseCity, baseCityName, effectiveBaseCity and
 * effectiveBaseCitySource ("person" | "organisation" | null).
 * Same organisation only (other tenants' people answer 404). A change that
 * leaves the organisation without an active administrator is refused (409).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import type { User } from "@/lib/db/schema";
import {
  auditAdmin, badRequest, checkCostCentre, checkManager, checkRole, checkText, checkTier,
  conflict, findOrgUser, json, readObject, requireAdmin, unknownKey, userNotFound, wouldRemoveLastAdmin,
} from "@/lib/auth/admin";
import { adminUserRow as adminUserView, checkBaseCity } from "@/lib/org/identity";
import { setTravelDesk } from "@/lib/org/fulfilment";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Params) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const user = findOrgUser(admin.orgId, id);
  return user ? json({ user: adminUserView(user) }) : userNotFound();
}

const PATCH_KEYS = ["role", "managerId", "department", "costCentreId", "tier", "firstName", "lastName", "baseCity", "travelDesk"] as const;

export async function PATCH(req: Request, ctx: Params) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, PATCH_KEYS);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);
  if (Object.keys(body).length === 0) return badRequest("Nothing to change.");

  return db.tx(() => {
    const user = findOrgUser(admin.orgId, id);
    if (!user) return userNotFound();
    const next: Partial<Omit<User, "managerId" | "baseCity">> & { managerId?: string | null; baseCity?: string | null } = {};
    if (body.role !== undefined) {
      const role = checkRole(body.role);
      if ("error" in role) return badRequest(role.error, "role");
      next.role = role.value;
    }
    if (body.tier !== undefined) {
      const tier = checkTier(body.tier);
      if ("error" in tier) return badRequest(tier.error, "tier");
      next.tier = tier.value;
    }
    for (const field of ["department", "firstName", "lastName"] as const) {
      if (body[field] === undefined) continue;
      const text = checkText(body[field], field);
      if ("error" in text) return badRequest(text.error, field);
      next[field] = text.value;
    }
    if (body.costCentreId !== undefined) {
      const costCentre = checkCostCentre(admin.orgId, body.costCentreId);
      if ("error" in costCentre) return badRequest(costCentre.error, "costCentreId");
      next.costCentreId = costCentre.value;
    }
    if (body.managerId !== undefined) {
      const manager = checkManager(admin.orgId, user.id, body.managerId);
      if ("error" in manager) return badRequest(manager.error, "managerId");
      next.managerId = manager.value;
    }
    if (body.baseCity !== undefined) {
      const city = checkBaseCity(body.baseCity);
      if ("error" in city) return badRequest(city.error, "baseCity");
      next.baseCity = city.value;
    }
    if (body.travelDesk !== undefined && typeof body.travelDesk !== "boolean") return badRequest("travelDesk must be true or false.", "travelDesk");
    if (next.role !== undefined && next.role !== "admin" && wouldRemoveLastAdmin(user)) {
      return conflict("This change would leave the organisation without an active administrator.", "last_admin");
    }

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [field, to] of Object.entries(next)) {
      const from = (user as unknown as Record<string, unknown>)[field] ?? null;
      if (from !== (to ?? null)) changes[field] = { from, to: to ?? null };
    }
    // The grant is audited on its own (admin:travel-desk:grant / revoke).
    const deskChanged = typeof body.travelDesk === "boolean" && setTravelDesk(admin, user, body.travelDesk);
    if (Object.keys(changes).length === 0) return json({ user: adminUserView(user), changed: deskChanged ? ["travelDesk"] : [] });
    for (const [field, change] of Object.entries(changes)) {
      if ((field === "managerId" || field === "baseCity") && change.to === null) delete user[field];
      else Object.assign(user, { [field]: change.to });
    }
    auditAdmin(admin, "admin:user:update", "user", user.id, { changes });
    return json({ user: adminUserView(user), changed: [...Object.keys(changes), ...(deskChanged ? ["travelDesk"] : [])] });
  });
}
