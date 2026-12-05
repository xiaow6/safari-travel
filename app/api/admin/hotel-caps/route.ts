/**
 * GET /api/admin/hotel-caps
 * PUT /api/admin/hotel-caps  { defaultNightlyCapZar, seasons, cities }
 *
 * Nightly hotel caps (ZAR per room per night) by city and season for the
 * administrator's organisation (Organization.hotelCaps; Navan study R4).
 * PUT replaces the whole configuration. A change applies to new searches and
 * unsubmitted trips; trips already submitted keep the caps recorded at
 * submission. Every change is audited (admin:hotel-caps:update).
 *
 * Both return the table view (lib/policy/hotel-caps.ts hotelCapsTable):
 * { configured, defaultNightlyCapZar, seasons[], columns[], rows[], updatedAt, updatedBy }
 * PUT adds `changed`: the parts that changed ("defaultNightlyCapZar", "seasons", "cities").
 * Sending { defaultNightlyCapZar: null, seasons: [], cities: [] } clears all caps.
 *
 * Lost updates: PUT takes `updatedAt`, the value the page loaded (null when
 * nothing was configured). If the caps were saved since → 409
 * { code: "settings_changed", current: <table view> }. Without `updatedAt` the
 * save is accepted and the response carries `deprecation` (lib/policy/settings-version.ts).
 * A save that changes nothing is accepted either way.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import type { HotelCapPolicy } from "@/lib/db/schema";
import { auditAdmin, badRequest, json, readObject, requireAdmin } from "@/lib/auth/admin";
import { CITIES } from "@/lib/agents/inventory-gen";
import { hotelCapsTable, parseHotelCapPolicy } from "@/lib/policy/hotel-caps";
import { nextVersion, SETTINGS_VERSION_DEPRECATION, settingsChangedBody, takeExpectedVersion, versionConflict } from "@/lib/policy/settings-version";

export const runtime = "nodejs";

const cityName = (code: string) => CITIES.find((c) => c.iata === code)?.name;
const isCity = (code: string) => CITIES.some((c) => c.iata === code);
const view = (policy: HotelCapPolicy | undefined) => hotelCapsTable(policy, cityName);

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
  if (!org) return json({ error: "organisation not found" }, 404);
  return json(view(org.hotelCaps));
}

export async function PUT(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const version = takeExpectedVersion(body);
  if ("error" in version) return badRequest(version.error, "updatedAt");
  const deprecation = version.expected.present ? {} : { deprecation: SETTINGS_VERSION_DEPRECATION };
  const parsed = parseHotelCapPolicy(version.rest, isCity);
  if (!parsed.ok) return badRequest(parsed.error, parsed.field || undefined);

  return db.tx(() => {
    const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
    if (!org) return json({ error: "organisation not found" }, 404);
    const before = org.hotelCaps;
    const empty = parsed.policy.defaultNightlyCapZar === null && parsed.policy.seasons.length === 0 && parsed.policy.cities.length === 0;
    const parts = ["defaultNightlyCapZar", "seasons", "cities"] as const;
    const changed = parts.filter((part) => JSON.stringify(before?.[part] ?? (part === "defaultNightlyCapZar" ? null : [])) !== JSON.stringify(parsed.policy[part]));
    if (changed.length === 0) return json({ ...view(before), changed: [], ...deprecation });
    if (versionConflict(before?.updatedAt, version.expected)) return json(settingsChangedBody(view(before)), 409);

    const changes = Object.fromEntries(changed.map((part) => [part, { from: before?.[part] ?? null, to: parsed.policy[part] }]));
    if (empty) delete org.hotelCaps;
    else org.hotelCaps = { ...parsed.policy, updatedAt: nextVersion(before?.updatedAt), updatedBy: admin.id };
    auditAdmin(admin, "admin:hotel-caps:update", "policy", org.id, { changes, cleared: empty });
    return json({ ...view(org.hotelCaps), changed, ...deprecation });
  });
}
