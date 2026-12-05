/**
 * GET   /api/admin/allowances
 * PATCH /api/admin/allowances
 *   { updatedAt (as loaded; 409 settings_changed { current } when it no longer matches),
 *     perDiem?: { domestic?: [{ effectiveFrom, amountZarPerDay, note? }], international?: [...] },
 *     mileage?: [{ effectiveFrom, ratePerKmZar, note? }] }
 * The organisation's per-diem and mileage rates. A list sent replaces the
 * stored one. No rate is shipped: the response carries the label "Confirm
 * against the current SARS table" and clearly marked examples that are
 * never applied. Lines already claimed keep the rate they were computed with.
 * Administrators only, SAFIRI_AUTH_MODE=required only. Changes are audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { auditAdmin, badRequest, json, readObject, requireAdmin } from "@/lib/auth/admin";
import { allowancesView, applyAllowancesPatch } from "@/lib/expenses/allowances";
import { checkSettingsVersion } from "@/lib/org/settings-version";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json(allowancesView(admin.orgId));
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => {
    const version = checkSettingsVersion(body, allowancesView(admin.orgId).updatedAt, () => allowancesView(admin.orgId));
    if (!version.ok) return version.response;
    const result = applyAllowancesPatch(admin.orgId, version.body, admin.id);
    if ("error" in result) return badRequest(result.error, result.field);
    const changed = Object.keys(result.changes);
    if (changed.length) auditAdmin(admin, "admin:allowances:update", "policy", admin.orgId, { changes: result.changes });
    return json({ ...allowancesView(admin.orgId), changed, ...(version.deprecation ? { deprecation: version.deprecation } : {}) });
  });
}
