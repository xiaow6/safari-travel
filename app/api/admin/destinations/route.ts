/**
 * GET /api/admin/destinations
 * PUT /api/admin/destinations  { destinations: [{ code, level, note, advisory? }] }
 *
 * Restricted destinations for the administrator's organisation
 * (Organization.restrictedDestinations; Navan study R13). `code` is an IATA
 * city code (3 letters) or an ISO country code (2 letters); a city row wins
 * over its country's row. `level`:
 *   "blocked"         the trip cannot be submitted (409 destination_blocked)
 *   "extra-approval"  the approval route becomes dual whatever the amount
 *   "advisory"        no restriction; note and advisory are shown
 * `note` (1–500 characters) is shown to the traveller and the approver;
 * `advisory` (optional, e.g. "confirm the hotel has backup power") is
 * returned with search offers and on the trip.
 *
 * PUT replaces the whole list. A change applies to new submissions only:
 * submitted trips keep the list recorded at submission. Every change is
 * audited (admin:destinations:update).
 *
 * Both return { configured, levels[], destinations[{ code, level, note,
 * advisory, scope, name, country, knownCountry }], updatedAt, updatedBy };
 * PUT adds `changed` (true/false). Sending { destinations: [] } clears the list.
 *
 * Lost updates: PUT takes `updatedAt`, the value the page loaded (null when
 * no list was configured). If the list was saved since → 409
 * { code: "settings_changed", current: <view> }. Without `updatedAt` the save
 * is accepted and the response carries `deprecation`. A save that changes
 * nothing is accepted either way.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { auditAdmin, badRequest, json, readObject, requireAdmin } from "@/lib/auth/admin";
import { parseRestrictedDestinations, restrictedDestinationsView } from "@/lib/policy/destinations";
import { nextVersion, SETTINGS_VERSION_DEPRECATION, settingsChangedBody, takeExpectedVersion, versionConflict } from "@/lib/policy/settings-version";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
  if (!org) return json({ error: "organisation not found" }, 404);
  return json(restrictedDestinationsView(org.restrictedDestinations));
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
  const parsed = parseRestrictedDestinations(version.rest);
  if (!parsed.ok) return badRequest(parsed.error, parsed.field || undefined);

  return db.tx(() => {
    const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
    if (!org) return json({ error: "organisation not found" }, 404);
    const before = org.restrictedDestinations?.destinations ?? [];
    const after = parsed.policy.destinations;
    if (JSON.stringify(before) === JSON.stringify(after)) return json({ ...restrictedDestinationsView(org.restrictedDestinations), changed: false, ...deprecation });
    if (versionConflict(org.restrictedDestinations?.updatedAt, version.expected)) return json(settingsChangedBody(restrictedDestinationsView(org.restrictedDestinations)), 409);

    const key = (d: { code: string }) => d.code;
    const added = after.filter((d) => !before.some((b) => key(b) === key(d)));
    const removed = before.filter((d) => !after.some((a) => key(a) === key(d)));
    const updated = after.flatMap((d) => {
      const old = before.find((b) => key(b) === key(d));
      return old && JSON.stringify(old) !== JSON.stringify(d) ? [{ code: d.code, from: old, to: d }] : [];
    });
    const cleared = after.length === 0;
    if (cleared) delete org.restrictedDestinations;
    else org.restrictedDestinations = { destinations: after, updatedAt: nextVersion(org.restrictedDestinations?.updatedAt), updatedBy: admin.id };
    auditAdmin(admin, "admin:destinations:update", "policy", org.id, { added, removed, updated, cleared });
    return json({ ...restrictedDestinationsView(org.restrictedDestinations), changed: true, ...deprecation });
  });
}
