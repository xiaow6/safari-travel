/**
 * Cost centres and their budgets, maintained by an administrator (round 9,
 * O4). Spend (spentZarFy) is computed from settled payments less refunds in
 * the budget's financial year, as Reports counts it (lib/org/financial-year.ts).
 *
 * A cost centre may be removed only while nothing uses it: no person, trip
 * or policy refers to it. Each record carries updatedAt for the lost-update
 * guard (409 settings_changed). Audited: admin:cost-centre:create, :update,
 * :delete.
 */
import type { CostCentre, User } from "../db/schema";
import { db, newId } from "../db/store";
import { auditAdmin } from "../auth/admin";
import { checkSettingsVersion, nextUpdatedAt } from "./settings-version";
import { costCentreSpend, financialYearLabel, financialYearStartMonth } from "./financial-year";
import { budgetPosition } from "../policy/budget";

export const MAX_BUDGET = 10_000_000_000;
const CODE = /^[A-Z0-9][A-Z0-9-]{1,31}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const fullName = (user: User | undefined) => (user ? `${user.firstName} ${user.lastName}` : null);

export function costCentreView(centre: CostCentre) {
  const owner = centre.ownerId ? db.state.users.find((user) => user.id === centre.ownerId && user.orgId === centre.orgId) : undefined;
  const people = db.state.users.filter((user) => user.orgId === centre.orgId && user.costCentreId === centre.id && !user.deactivatedAt).length;
  const spend = costCentreSpend(centre);
  // One budget figure everywhere (lib/policy/budget.ts): spent, approved-but-unpaid, remaining.
  const position = budgetPosition(centre);
  const remaining = position.remainingZar;
  return {
    id: centre.id,
    code: centre.code,
    name: centre.name ?? null,
    ownerId: owner ? owner.id : null,
    ownerName: fullName(owner),
    fiscalYear: centre.fiscalYear,
    /** The months of that financial year: { from, to } (YYYY-MM), its start month (1–12) and words for it. */
    financialYear: { from: spend.from, to: spend.to, startMonth: financialYearStartMonth(centre.orgId), label: financialYearLabel(centre.orgId, centre.fiscalYear) },
    budgetZarFy: centre.budgetZarFy,
    /** Settled payments less refunds of the trips charged to it in that financial year (as Reports counts spend). */
    spentZarFy: spend.spentZar,
    /** Trips with a payment or refund in that financial year. */
    spentTripCount: spend.tripCount,
    /** Approved trips charged to it that are not paid yet, at their current total. */
    committedZarFy: position.committedZar,
    committedTripCount: position.committedTripIds.length,
    /** Budget less spent less committed: the figure budget checks use. */
    remainingZarFy: remaining,
    /** Share of the budget spent (0.25 = 25 %); null without a budget. */
    utilisation: centre.budgetZarFy > 0 ? Math.round((spend.spentZar / centre.budgetZarFy) * 10_000) / 10_000 : null,
    people,
    inUse: inUse(centre),
    updatedAt: centre.updatedAt ?? null,
    updatedBy: centre.updatedBy ?? null,
  };
}

/** What refers to the cost centre (and so prevents removing it). */
function inUse(centre: CostCentre): { people: number; trips: number } {
  return {
    people: db.state.users.filter((user) => user.costCentreId === centre.id).length,
    trips: db.state.trips.filter((trip) => trip.costCentreId === centre.id).length,
  };
}

export const listCostCentres = (orgId: string) =>
  db.state.costCentres.filter((centre) => centre.orgId === orgId).sort((a, b) => a.code.localeCompare(b.code)).map(costCentreView);

export const findCostCentre = (orgId: string, id: string) => db.state.costCentres.find((centre) => centre.id === id && centre.orgId === orgId);

type Fail = { ok: false; status: 400 | 404 | 409; body: { error: string; field?: string; code?: string } };
export type CentreResult = { ok: true; status: 200 | 201; body: Record<string, unknown> } | Fail | { ok: false; response: Response };
const bad = (error: string, field?: string): Fail => ({ ok: false, status: 400, body: { error, ...(field ? { field } : {}) } });

interface Fields { code?: string; name?: string | null; ownerId?: string | null; budgetZarFy?: number; fiscalYear?: number }

function checkFields(admin: User, body: Record<string, unknown>, selfId: string | null): Fields | Fail {
  const out: Fields = {};
  if ("code" in body) {
    const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!CODE.test(code)) return bad("The code must be 2–32 letters, digits or dashes, such as OPS-JHB.", "code");
    if (db.state.costCentres.some((centre) => centre.orgId === admin.orgId && centre.id !== selfId && centre.code.toUpperCase() === code)) {
      return { ok: false, status: 409, body: { error: "Another cost centre already has this code.", field: "code", code: "code_taken" } };
    }
    out.code = code;
  }
  if ("name" in body) {
    if (body.name === null || (typeof body.name === "string" && !body.name.trim())) out.name = null;
    else if (typeof body.name !== "string" || body.name.trim().length > 100 || CONTROL.test(body.name)) return bad("The name must be at most 100 characters on one line.", "name");
    else out.name = body.name.trim();
  }
  if ("ownerId" in body) {
    if (body.ownerId === null || body.ownerId === "") out.ownerId = null;
    else {
      const owner = typeof body.ownerId === "string" ? db.state.users.find((user) => user.id === body.ownerId && user.orgId === admin.orgId) : undefined;
      if (!owner || owner.deactivatedAt) return bad("The owner must be an active person of this organisation.", "ownerId");
      out.ownerId = owner.id;
    }
  }
  if ("budgetZarFy" in body) {
    const value = body.budgetZarFy;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_BUDGET || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
      return bad("The budget must be a rand amount of 0 or more, with at most two decimals.", "budgetZarFy");
    }
    out.budgetZarFy = value;
  }
  if ("fiscalYear" in body) {
    if (!Number.isInteger(body.fiscalYear) || (body.fiscalYear as number) < 2000 || (body.fiscalYear as number) > 2100) return bad("The financial year must be a year such as 2026.", "fiscalYear");
    out.fiscalYear = body.fiscalYear as number;
  }
  return out;
}

const KEYS = ["code", "name", "ownerId", "budgetZarFy", "fiscalYear"];

/** POST body: { code, budgetZarFy, name?, ownerId?, fiscalYear? }. Call inside db.tx. */
export function createCostCentre(admin: User, body: Record<string, unknown>): CentreResult {
  const extra = Object.keys(body).find((key) => !KEYS.includes(key));
  if (extra) return bad(`Unknown field: ${extra}.`, extra);
  if (!("code" in body)) return bad("A code is required.", "code");
  if (!("budgetZarFy" in body)) return bad("A budget is required (0 for none).", "budgetZarFy");
  const fields = checkFields(admin, body, null);
  if ("ok" in fields) return fields;
  const siblings = db.state.costCentres.filter((centre) => centre.orgId === admin.orgId);
  const legalEntityId = siblings[0]?.legalEntityId ?? db.state.legalEntities.find((entity) => entity.orgId === admin.orgId)?.id;
  if (!legalEntityId) return bad("The organisation has no legal entity to attach a cost centre to.", "code");
  const fiscalYear = fields.fiscalYear ?? siblings[0]?.fiscalYear ?? new Date().getUTCFullYear();
  const at = nextUpdatedAt(null);
  const centre: CostCentre = {
    id: newId("CC"), orgId: admin.orgId, legalEntityId, code: fields.code!, ownerId: fields.ownerId ?? "",
    budgetZarFy: fields.budgetZarFy!, spentZarFy: 0, fiscalYear,
    ...(fields.name ? { name: fields.name } : {}), updatedAt: at, updatedBy: admin.id,
  };
  db.state.costCentres.push(centre);
  auditAdmin(admin, "admin:cost-centre:create", "policy", centre.id, { code: centre.code, name: centre.name ?? null, ownerId: centre.ownerId || null, budgetZarFy: centre.budgetZarFy, fiscalYear });
  return { ok: true, status: 201, body: { costCentre: costCentreView(centre) } };
}

/** PATCH body: any of code, name, ownerId, budgetZarFy, fiscalYear, plus updatedAt as loaded. Call inside db.tx. */
export function updateCostCentre(admin: User, id: string, raw: Record<string, unknown>): CentreResult {
  const centre = findCostCentre(admin.orgId, id);
  if (!centre) return { ok: false, status: 404, body: { error: "cost centre not found" } };
  const version = checkSettingsVersion(raw, centre.updatedAt, () => costCentreView(centre));
  if (!version.ok) return { ok: false, response: version.response };
  const body = version.body;
  const extra = Object.keys(body).find((key) => !KEYS.includes(key));
  if (extra) return bad(`Unknown field: ${extra}.`, extra);
  if (!Object.keys(body).length) return bad("Nothing to change.");
  const fields = checkFields(admin, body, centre.id);
  if ("ok" in fields) return fields;
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const current: Record<string, unknown> = { code: centre.code, name: centre.name ?? null, ownerId: centre.ownerId || null, budgetZarFy: centre.budgetZarFy, fiscalYear: centre.fiscalYear };
  for (const [key, to] of Object.entries(fields)) if (current[key] !== (to ?? null)) changes[key] = { from: current[key], to: to ?? null };
  const deprecation = version.deprecation ? { deprecation: version.deprecation } : {};
  if (!Object.keys(changes).length) return { ok: true, status: 200, body: { costCentre: costCentreView(centre), changed: [], ...deprecation } };
  if ("code" in changes) centre.code = fields.code!;
  if ("name" in changes) { if (fields.name) centre.name = fields.name; else delete centre.name; }
  if ("ownerId" in changes) centre.ownerId = fields.ownerId ?? "";
  if ("budgetZarFy" in changes) centre.budgetZarFy = fields.budgetZarFy!;
  if ("fiscalYear" in changes) centre.fiscalYear = fields.fiscalYear!;
  centre.updatedAt = nextUpdatedAt(centre.updatedAt);
  centre.updatedBy = admin.id;
  auditAdmin(admin, "admin:cost-centre:update", "policy", centre.id, { code: centre.code, changes });
  return { ok: true, status: 200, body: { costCentre: costCentreView(centre), changed: Object.keys(changes), ...deprecation } };
}

/** Remove an unused cost centre. Call inside db.tx. */
export function deleteCostCentre(admin: User, id: string): CentreResult {
  const centre = findCostCentre(admin.orgId, id);
  if (!centre) return { ok: false, status: 404, body: { error: "cost centre not found" } };
  const use = inUse(centre);
  if (use.people || use.trips) {
    const parts = [use.people ? `${use.people} ${use.people === 1 ? "person" : "people"}` : "", use.trips ? `${use.trips} ${use.trips === 1 ? "trip" : "trips"}` : ""].filter(Boolean);
    return { ok: false, status: 409, body: { error: `This cost centre is still used by ${parts.join(" and ")}; move them to another cost centre first.`, code: "cost_centre_in_use" } };
  }
  db.state.costCentres = db.state.costCentres.filter((candidate) => candidate !== centre);
  auditAdmin(admin, "admin:cost-centre:delete", "policy", centre.id, { code: centre.code, budgetZarFy: centre.budgetZarFy });
  return { ok: true, status: 200, body: { deleted: centre.id } };
}
