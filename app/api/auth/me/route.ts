/**
 * GET /api/auth/me — current session user (or null) and the auth mode.
 * Always 200: "nobody is signed in" is a normal answer for this probe, so the
 * sign-in page does not log a failed request. Business routes still answer 401.
 *
 * Signed in, it also says what the UI may offer (the server still checks):
 *   actsFor    [{ userId, firstName, lastName, validUntil }] — valid on-behalf
 *              grants: the person may book and claim for these colleagues.
 *   scenarios  [{ id, allowed: true } | { id, allowed: false, status, reason }]
 *              — Hub scenarios POST /api/trips/start would accept from them
 *              (all allowed in demo sign-in mode).
 *   profile    { complete, missing[], consentCurrent } — traveller profile status.
 *   organization { id, name, shortName, displayShortName, country, countryName,
 *              defaultBaseCity, defaultBaseCityName } — the person's
 *              organisation, for the header and page titles.
 *   user.baseCity (the person's own IATA city code, or null), baseCityName,
 *              effectiveBaseCity (baseCity ?? organization.defaultBaseCity),
 *              effectiveBaseCityName, effectiveBaseCitySource ("person" |
 *              "organisation" | null): where trips start (lib/org/identity.ts).
 *   gettingStarted { role, steps: [{ id, done: true | false | null, evidence }],
 *              done, derivable } — first-run checklist progress from data
 *              (lib/org/getting-started.ts; null: the data cannot tell).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { publicUser, sessionToken, userForToken } from "@/lib/auth/session";
import { actsFor, profileStatus, scenarioStarts } from "@/lib/auth/capabilities";
import { getAuthMode } from "@/lib/server/config";
import { baseCityFor, cityName, organizationOf, organizationView } from "@/lib/org/identity";
import { gettingStarted } from "@/lib/org/getting-started";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const authMode = getAuthMode();
  const user = userForToken(sessionToken(req));
  const headers = { "Cache-Control": "no-store" };
  if (!user) {
    return Response.json({ authMode, user: null }, { headers });
  }
  const org = organizationOf(user.orgId);
  return Response.json({
    authMode,
    user: (() => {
      const base = baseCityFor(user);
      return {
        ...publicUser(user),
        baseCity: user.baseCity ?? null, baseCityName: user.baseCity ? cityName(user.baseCity) : null,
        effectiveBaseCity: base.code, effectiveBaseCityName: base.name, effectiveBaseCitySource: base.source,
        // Round 11 (UI W1): shows the "Travel desk" entry to people with the permission.
        travelDesk: Boolean(user.travelDesk),
      };
    })(),
    organization: org ? organizationView(org) : null,
    actsFor: actsFor(user),
    scenarios: await scenarioStarts(user, authMode === "required"),
    profile: profileStatus(user),
    gettingStarted: gettingStarted(user),
  }, { headers });
}
