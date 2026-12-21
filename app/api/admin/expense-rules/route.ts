/**
 * GET   /api/admin/expense-rules
 * PATCH /api/admin/expense-rules  { updatedAt, rules: { [ruleId]: { enabled?, params? } } }
 *   updatedAt as loaded; 409 settings_changed { current } when it no longer matches.
 * The organisation's expense audit rules: on/off and thresholds. New
 * screenings (and re-screening after an employee's answer) use the new
 * settings; decisions already made are kept.
 * Administrators only, SAFIRI_AUTH_MODE=required only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { auditAdmin, badRequest, json, readObject, requireAdmin } from "@/lib/auth/admin";
import { applyRulesPatch, rulesView } from "@/lib/expenses/config";
import { checkSettingsVersion } from "@/lib/org/settings-version";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json(rulesView(admin.orgId));
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => {
    const version = checkSettingsVersion(body, rulesView(admin.orgId).updatedAt, () => rulesView(admin.orgId));
    if (!version.ok) return version.response;
    const result = applyRulesPatch(admin.orgId, version.body, admin.id);
    if ("error" in result) return badRequest(result.error, "rules");
    const changed = Object.keys(result.changes);
    if (changed.length) auditAdmin(admin, "admin:expense-rules:update", "policy", admin.orgId, { changes: result.changes });
    return json({ ...rulesView(admin.orgId), changed, ...(version.deprecation ? { deprecation: version.deprecation } : {}) });
  });
}
