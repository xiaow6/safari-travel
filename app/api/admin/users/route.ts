/**
 * GET  /api/admin/users?q=&page=1&pageSize=25&status=active|deactivated|all
 *      People of the administrator's organisation, searched by name or email.
 * POST /api/admin/users  { email, firstName, lastName, role, department,
 *      costCentreId, tier?, managerId?, baseCity? }  Creates a person without a password;
 *      issue a setup link with POST /api/admin/users/{id}/invite.
 * Administrators only, SAFIRI_AUTH_MODE=required only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db, newId } from "@/lib/db/store";
import type { User } from "@/lib/db/schema";
import {
  auditAdmin, badRequest, checkCostCentre, checkEmail, checkManager, checkRole, checkText, checkTier,
  conflict, json, readObject, requireAdmin, unknownKey,
} from "@/lib/auth/admin";
import { adminUserRow as adminUserView, checkBaseCity } from "@/lib/org/identity";

export const runtime = "nodejs";

const MAX_PAGE_SIZE = 100;

function positiveInt(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  return /^\d{1,6}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : null;
}

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const params = new URL(req.url).searchParams;
  const allowed = ["q", "page", "pageSize", "status"];
  const extra = [...params.keys()].find((key) => !allowed.includes(key));
  if (extra) return badRequest(`Unknown query parameter: ${extra}.`, extra);
  const page = positiveInt(params.get("page"), 1);
  if (page === null) return badRequest("page must be a positive integer.", "page");
  const pageSize = positiveInt(params.get("pageSize"), 25);
  if (pageSize === null || pageSize > MAX_PAGE_SIZE) return badRequest(`pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}.`, "pageSize");
  const status = params.get("status") ?? "all";
  if (!["active", "deactivated", "all"].includes(status)) return badRequest("status must be active, deactivated or all.", "status");
  const q = (params.get("q") ?? "").trim().toLowerCase();
  if (q.length > 100) return badRequest("q must be at most 100 characters.", "q");

  const matches = db.state.users
    .filter((user) => user.orgId === admin.orgId)
    .filter((user) => status === "all" || (status === "active") === !user.deactivatedAt)
    .filter((user) => !q || `${user.firstName} ${user.lastName}`.toLowerCase().includes(q) || user.email.toLowerCase().includes(q))
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.id.localeCompare(b.id));
  const start = (page - 1) * pageSize;
  return json({
    users: matches.slice(start, start + pageSize).map(adminUserView),
    page,
    pageSize,
    total: matches.length,
  });
}

const CREATE_KEYS = ["email", "firstName", "lastName", "role", "tier", "department", "costCentreId", "managerId", "baseCity"] as const;

export async function POST(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, CREATE_KEYS);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);

  return db.tx(() => {
    const email = checkEmail(body.email);
    if ("error" in email) return badRequest(email.error, "email");
    const firstName = checkText(body.firstName, "firstName");
    if ("error" in firstName) return badRequest(firstName.error, "firstName");
    const lastName = checkText(body.lastName, "lastName");
    if ("error" in lastName) return badRequest(lastName.error, "lastName");
    const role = checkRole(body.role);
    if ("error" in role) return badRequest(role.error, "role");
    const tier = body.tier === undefined ? { value: 1 as const } : checkTier(body.tier);
    if ("error" in tier) return badRequest(tier.error, "tier");
    const department = checkText(body.department, "department");
    if ("error" in department) return badRequest(department.error, "department");
    const costCentre = checkCostCentre(admin.orgId, body.costCentreId);
    if ("error" in costCentre) return badRequest(costCentre.error, "costCentreId");
    const manager = body.managerId === undefined ? { value: null } : checkManager(admin.orgId, null, body.managerId);
    if ("error" in manager) return badRequest(manager.error, "managerId");
    const baseCity = checkBaseCity(body.baseCity);
    if ("error" in baseCity) return badRequest(baseCity.error, "baseCity");
    // Sign-in is by email across the service, so addresses are unique everywhere.
    if (db.state.users.some((user) => user.email.toLowerCase() === email.value)) {
      return conflict("A user with this email already exists.", "email_taken");
    }

    const user: User = {
      id: newId("USR"),
      orgId: admin.orgId,
      email: email.value,
      firstName: firstName.value,
      lastName: lastName.value,
      role: role.value,
      tier: tier.value,
      department: department.value,
      costCentreId: costCentre.value,
      ...(manager.value ? { managerId: manager.value } : {}),
      ...(baseCity.value ? { baseCity: baseCity.value } : {}),
    };
    db.state.users.push(user);
    auditAdmin(admin, "admin:user:create", "user", user.id, {
      email: user.email, role: user.role, tier: user.tier, department: user.department,
      costCentreId: user.costCentreId, managerId: user.managerId ?? null, baseCity: user.baseCity ?? null,
    });
    return json({ user: adminUserView(user) }, 201);
  });
}
