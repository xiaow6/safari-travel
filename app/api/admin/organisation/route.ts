/**
 * GET   /api/admin/organisation
 * PATCH /api/admin/organisation
 *   { updatedAt (as loaded; 409 settings_changed { current } when it no longer matches),
 *     name?, shortName? (null clears), country? (ZA, NG, KE, EG, MA),
 *     defaultBaseCity? (IATA city code or a known city name; null clears) }
 * The organisation's display name, short name, home country and the base
 * city used for people without one of their own (lib/org/identity.ts).
 * Both return { organization: { id, name, shortName, displayShortName,
 * country, countryName, defaultBaseCity, defaultBaseCityName, updatedAt,
 * updatedBy } }; PATCH adds changed: string[] (and deprecation without
 * updatedAt). Administrators only, SAFIRI_AUTH_MODE=required only. Audited
 * (admin:organisation:update).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { organizationOf, organizationSettingsView, updateOrganisation } from "@/lib/org/identity";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const org = organizationOf(admin.orgId);
  if (!org) return json({ error: "organisation not found" }, 404);
  return json({ organization: organizationSettingsView(org) });
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => {
    const result = updateOrganisation(admin, body);
    if ("response" in result) return result.response;
    return json(result.body, result.status);
  });
}
