/**
 * GET   /api/admin/approval-sla
 * PATCH /api/admin/approval-sla
 *   { updatedAt (as loaded; 409 settings_changed { current } when it no longer matches),
 *     workingHours?: number | null, dayStartHour?: 0–23, dayEndHour?: 1–24, remind?: boolean }
 * How many working hours an approval may wait before it is overdue. Working
 * time is weekdays between the day's hours in South African time, skipping
 * public holidays (list maintained in lib/org/working-time.ts). workingHours
 * null switches due times off. Overdue approvals get one reminder e-mail;
 * nothing is ever approved or escalated automatically.
 * Administrators only, SAFIRI_AUTH_MODE=required only. Changes are audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { auditAdmin, badRequest, json, readObject, requireAdmin } from "@/lib/auth/admin";
import { applySlaPatch, slaView } from "@/lib/org/approval-sla";
import { checkSettingsVersion } from "@/lib/org/settings-version";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json(slaView(admin.orgId));
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => {
    const version = checkSettingsVersion(body, slaView(admin.orgId).updatedAt, () => slaView(admin.orgId));
    if (!version.ok) return version.response;
    const result = applySlaPatch(admin.orgId, version.body, admin.id);
    if ("error" in result) return badRequest(result.error, result.field);
    const changed = JSON.stringify(result.from) !== JSON.stringify(result.to);
    if (changed) auditAdmin(admin, "admin:approval-sla:update", "policy", admin.orgId, { from: result.from, to: result.to });
    return json({ ...slaView(admin.orgId), changed, ...(version.deprecation ? { deprecation: version.deprecation } : {}) });
  });
}
