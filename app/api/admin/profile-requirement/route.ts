/**
 * GET /api/admin/profile-requirement
 * PUT /api/admin/profile-requirement  { requireCompleteBeforeBooking: boolean, updatedAt }
 *
 * Whether traveller profiles must be complete before booking
 * (Organization.profileRequirement; lib/pipeline/readiness.ts). Default off.
 *   on   with real sign-in a trip waits before booking (trip.profileHold)
 *        until every traveller's profile is complete; the owner and the
 *        travellers concerned are notified; the owner's confirm-cart checks
 *        again.
 *   off  booking goes ahead and the gaps are kept as trip.profileWarning.
 * A change applies to the next search → book step of any trip. Audited
 * (admin:profile-requirement:update).
 *
 * Both return { requireCompleteBeforeBooking, configured, enforcedNow,
 * updatedAt, updatedBy }. `enforcedNow` is false under demonstration sign-in,
 * where the setting is stored but booking never waits.
 *
 * Lost updates: as hotel caps and destinations, PUT takes the `updatedAt` the
 * page loaded (null when never saved) → 409 { code: "settings_changed",
 * current } when it no longer matches; without it the save is accepted with
 * `deprecation`.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import type { ProfileRequirementPolicy } from "@/lib/db/schema";
import { auditAdmin, badRequest, json, readObject, requireAdmin } from "@/lib/auth/admin";
import { getAuthMode } from "@/lib/server/config";
import { nextVersion, SETTINGS_VERSION_DEPRECATION, settingsChangedBody, takeExpectedVersion, versionConflict } from "@/lib/policy/settings-version";

export const runtime = "nodejs";

const view = (policy: ProfileRequirementPolicy | undefined) => ({
  requireCompleteBeforeBooking: policy?.requireCompleteBeforeBooking ?? false,
  configured: !!policy,
  enforcedNow: !!policy?.requireCompleteBeforeBooking && getAuthMode() === "required",
  updatedAt: policy?.updatedAt ?? null,
  updatedBy: policy?.updatedBy ?? null,
});

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
  if (!org) return json({ error: "organisation not found" }, 404);
  return json(view(org.profileRequirement));
}

export async function PUT(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const version = takeExpectedVersion(body);
  if ("error" in version) return badRequest(version.error, "updatedAt");
  const extra = Object.keys(version.rest).find((key) => key !== "requireCompleteBeforeBooking");
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);
  const value = version.rest.requireCompleteBeforeBooking;
  if (typeof value !== "boolean") return badRequest("requireCompleteBeforeBooking must be true or false.", "requireCompleteBeforeBooking");
  const deprecation = version.expected.present ? {} : { deprecation: SETTINGS_VERSION_DEPRECATION };

  return db.tx(() => {
    const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
    if (!org) return json({ error: "organisation not found" }, 404);
    const before = org.profileRequirement;
    if ((before?.requireCompleteBeforeBooking ?? false) === value && before) return json({ ...view(before), changed: false, ...deprecation });
    if (versionConflict(before?.updatedAt, version.expected)) return json(settingsChangedBody(view(before)), 409);
    org.profileRequirement = { requireCompleteBeforeBooking: value, updatedAt: nextVersion(before?.updatedAt), updatedBy: admin.id };
    auditAdmin(admin, "admin:profile-requirement:update", "policy", org.id, { from: before?.requireCompleteBeforeBooking ?? false, to: value });
    return json({ ...view(org.profileRequirement), changed: true, ...deprecation });
  });
}
