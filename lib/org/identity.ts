/**
 * Organisation identity (walkthrough round 9, O1): display name, short name,
 * home country and default base city, plus each person's base city.
 *
 * Read by GET /api/auth/me (organization block; handed over as a patch) and
 * GET/PATCH /api/admin/organisation. A person's base city (User.baseCity, an
 * IATA city code) is where their trips start; `baseCityFor` falls back to the
 * organisation's default. The pipeline reads it through `baseCityFor`.
 */
import type { Organization, User } from "../db/schema";
import { db } from "../db/store";
import { financialYearLabel, financialYearOf, financialYearStartMonth } from "./financial-year";
import { CITIES } from "../agents/inventory-gen";
import { adminUserView, auditAdmin } from "../auth/admin";
import { checkSettingsVersion, nextUpdatedAt } from "./settings-version";

export const COUNTRIES: Record<Organization["country"], string> = {
  ZA: "South Africa", NG: "Nigeria", KE: "Kenya", EG: "Egypt", MA: "Morocco",
};

export const MAX_NAME = 120;
export const MAX_SHORT_NAME = 24;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** City name for a code Safiri knows, else null. */
export const cityName = (code: string | null | undefined) => (code ? CITIES.find((city) => city.iata === code)?.name ?? null : null);

/**
 * A base city as typed: an IATA city code ("jnb", "JNB") or a city name or
 * alias Safiri knows ("Johannesburg", "Joburg"). Empty or null clears it.
 */
export function checkBaseCity(raw: unknown): { value: string | null } | { error: string } {
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) return { value: null };
  if (typeof raw !== "string" || raw.length > 60 || CONTROL.test(raw)) return { error: "Base city must be a city code such as JNB, or the city's name." };
  const typed = raw.trim();
  const byCode = CITIES.find((city) => city.iata === typed.toUpperCase());
  if (byCode) return { value: byCode.iata };
  const lower = typed.toLowerCase();
  const byName = CITIES.find((city) => city.name.toLowerCase() === lower || city.aliases.includes(lower));
  if (byName) return { value: byName.iata };
  return { error: `Safiri does not know the city "${typed}". Use a city code such as JNB or CPT.` };
}

/** Where the person's trips start: their own base city, else the organisation's default, else none. */
export function baseCityFor(user: Pick<User, "orgId" | "baseCity">): { code: string | null; name: string | null; source: "person" | "organisation" | null } {
  if (user.baseCity) return { code: user.baseCity, name: cityName(user.baseCity), source: "person" };
  const fallback = db.state.organizations.find((org) => org.id === user.orgId)?.defaultBaseCity;
  if (fallback) return { code: fallback, name: cityName(fallback), source: "organisation" };
  return { code: null, name: null, source: null };
}

/** What the client shows of the organisation (GET /api/auth/me and the admin page). */
export function organizationView(org: Organization) {
  return {
    id: org.id,
    name: org.name,
    shortName: org.shortName ?? null,
    /** What to show where space is short: the short name when set, else the name. */
    displayShortName: org.shortName ?? org.name,
    country: org.country,
    countryName: COUNTRIES[org.country] ?? org.country,
    defaultBaseCity: org.defaultBaseCity ?? null,
    defaultBaseCityName: cityName(org.defaultBaseCity),
  };
}

export const organizationOf = (orgId: string) => db.state.organizations.find((org) => org.id === orgId);

/** Admin view, with the lost-update version. */
export function organizationSettingsView(org: Organization) {
  const year = financialYearOf(org.id);
  return {
    ...organizationView(org),
    /** First month (1–12) of the financial year; cost centre budgets run over it. */
    financialYearStartMonth: financialYearStartMonth(org.id),
    /** The financial year now, named by the year it ends, and its months in words. */
    currentFinancialYear: { year, label: financialYearLabel(org.id, year) },
    updatedAt: org.identityUpdatedAt ?? null, updatedBy: org.identityUpdatedBy ?? null,
  };
}

/** adminUserView plus the person's base city (adminUserView lives in lib/auth). */
export function adminUserRow(user: User) {
  const base = baseCityFor(user);
  return { ...adminUserView(user), baseCity: user.baseCity ?? null, baseCityName: cityName(user.baseCity), effectiveBaseCity: base.code, effectiveBaseCitySource: base.source, travelDesk: Boolean(user.travelDesk) };
}

function checkName(raw: unknown, label: string, max: number): { value: string } | { error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { error: `${label} is required.` };
  const value = raw.trim().replace(/\s+/g, " ");
  if (value.length > max || CONTROL.test(raw)) return { error: `${label} must be at most ${max} characters, on one line.` };
  return { value };
}

export type OrganisationUpdate =
  | { ok: true; status: 200; body: Record<string, unknown> }
  | { ok: false; status: 400 | 404; body: { error: string; field?: string } }
  | { ok: false; response: Response };

const FIELDS = ["name", "shortName", "country", "defaultBaseCity", "financialYearStartMonth"] as const;

/**
 * PATCH body: any of name, shortName (null clears), country, defaultBaseCity
 * (null clears), plus updatedAt as loaded. Call inside db.tx. Audited as
 * admin:organisation:update with from/to per changed field.
 */
export function updateOrganisation(admin: User, raw: Record<string, unknown>): OrganisationUpdate {
  const org = organizationOf(admin.orgId);
  if (!org) return { ok: false, status: 404, body: { error: "organisation not found" } };
  const version = checkSettingsVersion(raw, org.identityUpdatedAt, () => organizationSettingsView(org));
  if (!version.ok) return { ok: false, response: version.response };
  const body = version.body;
  const extra = Object.keys(body).find((key) => !(FIELDS as readonly string[]).includes(key));
  if (extra) return { ok: false, status: 400, body: { error: `Unknown field: ${extra}.`, field: extra } };
  if (!FIELDS.some((key) => key in body)) return { ok: false, status: 400, body: { error: "Send at least one of name, shortName, country, defaultBaseCity or financialYearStartMonth." } };

  const next: Partial<Pick<Organization, "name" | "shortName" | "country" | "defaultBaseCity" | "financialYearStartMonth">> = {};
  if ("name" in body) {
    const name = checkName(body.name, "The organisation's name", MAX_NAME);
    if ("error" in name) return { ok: false, status: 400, body: { error: name.error, field: "name" } };
    next.name = name.value;
  }
  if ("shortName" in body) {
    if (body.shortName === null || (typeof body.shortName === "string" && !body.shortName.trim())) next.shortName = undefined;
    else {
      const short = checkName(body.shortName, "The short name", MAX_SHORT_NAME);
      if ("error" in short) return { ok: false, status: 400, body: { error: short.error, field: "shortName" } };
      next.shortName = short.value;
    }
  }
  if ("country" in body) {
    if (typeof body.country !== "string" || !(body.country in COUNTRIES)) {
      return { ok: false, status: 400, body: { error: `Home country must be one of ${Object.values(COUNTRIES).join(", ")} (${Object.keys(COUNTRIES).join(", ")}).`, field: "country" } };
    }
    next.country = body.country as Organization["country"];
  }
  if ("financialYearStartMonth" in body) {
    const month = body.financialYearStartMonth;
    if (typeof month !== "number" || !Number.isInteger(month) || month < 1 || month > 12) return { ok: false, status: 400, body: { error: "The financial year must start in a month from 1 (January) to 12 (December).", field: "financialYearStartMonth" } };
    next.financialYearStartMonth = month === 1 ? undefined : month;
  }
  if ("defaultBaseCity" in body) {
    const city = checkBaseCity(body.defaultBaseCity);
    if ("error" in city) return { ok: false, status: 400, body: { error: city.error, field: "defaultBaseCity" } };
    next.defaultBaseCity = city.value ?? undefined;
  }

  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(next) as Array<keyof typeof next>) {
    const from = org[key] ?? null;
    const to = next[key] ?? null;
    if (from !== to) changes[key] = { from, to };
  }
  const deprecation = version.deprecation ? { deprecation: version.deprecation } : {};
  if (!Object.keys(changes).length) return { ok: true, status: 200, body: { organization: organizationSettingsView(org), changed: [], ...deprecation } };
  for (const key of Object.keys(changes) as Array<keyof typeof next>) {
    if (next[key] === undefined) delete org[key];
    else (org as unknown as Record<string, unknown>)[key] = next[key];
  }
  org.identityUpdatedAt = nextUpdatedAt(org.identityUpdatedAt);
  org.identityUpdatedBy = admin.id;
  auditAdmin(admin, "admin:organisation:update", "policy", org.id, { changes });
  return { ok: true, status: 200, body: { organization: organizationSettingsView(org), changed: Object.keys(changes), ...deprecation } };
}
