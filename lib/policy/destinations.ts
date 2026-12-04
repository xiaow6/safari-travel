/**
 * Restricted destinations (Navan study R13).
 *
 * An organisation lists cities (IATA city code) or countries (ISO 3166
 * alpha-2) that are blocked, need extra approval, or only carry an advisory.
 * A city row wins over its country's row. The list in force is the
 * organisation's current one until the trip is submitted; after that the
 * copy recorded at submission (policyAtSubmission.restrictedDestinations),
 * so an admin change reaches new submissions only.
 *
 *   blocked         submission is refused (code "destination_blocked")
 *   extra-approval  the route becomes dual approval whatever the amount
 *   advisory        no restriction; note and advisory are shown
 */
import { db } from "../db/store";
import type { DestinationNotice, RestrictedDestination, RestrictedDestinationLevel, RestrictedDestinationPolicy, Trip } from "../db/schema";
import { CITIES, resolveCity } from "../agents/inventory-gen";

export const DESTINATION_LEVELS: readonly RestrictedDestinationLevel[] = ["blocked", "extra-approval", "advisory"];
const MAX_DESTINATIONS = 300;
const MAX_NOTE = 500;

export class DestinationBlockedError extends Error {
  readonly code = "destination_blocked";
  constructor(readonly notice: DestinationNotice) {
    super(`Travel to ${notice.city ?? notice.country ?? notice.code} is blocked by your organisation's travel policy: ${notice.note}`);
    this.name = "DestinationBlockedError";
  }
}

export function orgRestrictedDestinations(orgId: string): RestrictedDestinationPolicy | null {
  return db.state.organizations.find((org) => org.id === orgId)?.restrictedDestinations ?? null;
}

/** The list that applies to a trip: the submission copy once submitted, else the organisation's current list. */
export function restrictedDestinationsForTrip(trip: Trip): RestrictedDestinationPolicy | null {
  const record = trip.policyAtSubmission;
  const submitted = record && (trip.stage ?? "plan") !== "plan" && record.restrictedDestinations !== undefined;
  return submitted ? record!.restrictedDestinations ?? null : orgRestrictedDestinations(trip.orgId);
}

/** The row for a destination (city name, alias or IATA code), or null. */
export function destinationNotice(policy: RestrictedDestinationPolicy | null | undefined, destination: string | undefined): DestinationNotice | null {
  if (!policy?.destinations.length || !destination) return null;
  const city = resolveCity(destination);
  const cityCode = city?.iata ?? (/^[A-Z]{3}$/.test(destination.trim().toUpperCase()) ? destination.trim().toUpperCase() : null);
  const country = city?.country ?? null;
  const row = (cityCode ? policy.destinations.find((d) => d.code === cityCode) : undefined)
    ?? (country ? policy.destinations.find((d) => d.code === country) : undefined);
  if (!row) return null;
  return {
    code: row.code,
    scope: row.code.length === 3 ? "city" : "country",
    level: row.level,
    note: row.note,
    advisory: row.advisory ?? null,
    city: cityCode,
    country,
  };
}

export function destinationNoticeForTrip(trip: Trip): DestinationNotice | null {
  return destinationNotice(restrictedDestinationsForTrip(trip), trip.destination);
}

/** Throws DestinationBlockedError when the trip's destination is blocked. */
export function assertDestinationAllowed(trip: Trip): DestinationNotice | null {
  const notice = destinationNoticeForTrip(trip);
  if (notice?.level === "blocked") throw new DestinationBlockedError(notice);
  return notice;
}

/* ------------------------------------------------------------------ */
/* Admin input                                                          */
/* ------------------------------------------------------------------ */

const KNOWN_COUNTRIES = new Set(CITIES.map((c) => c.country));
export const isKnownCity = (code: string) => CITIES.some((c) => c.iata === code);
/** Two-letter ISO code; known inventory countries and any other well-formed code are accepted. */
const isCountryCode = (code: string) => /^[A-Z]{2}$/.test(code);

export type DestinationsParseResult = { ok: true; policy: RestrictedDestinationPolicy } | { ok: false; error: string; field: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : undefined);

/** Validate a full replacement { destinations: [{ code, level, note, advisory? }] }. */
export function parseRestrictedDestinations(body: unknown): DestinationsParseResult {
  if (!isObject(body)) return { ok: false, error: "Body must be an object.", field: "" };
  const extra = Object.keys(body).find((k) => k !== "destinations");
  if (extra) return { ok: false, error: `Unknown field: ${extra}.`, field: extra };
  const list = body.destinations;
  if (!Array.isArray(list) || list.length > MAX_DESTINATIONS) return { ok: false, error: `destinations must be a list of at most ${MAX_DESTINATIONS}.`, field: "destinations" };
  const parsed: RestrictedDestination[] = [];
  for (const [i, raw] of list.entries()) {
    const at = `destinations[${i}]`;
    if (!isObject(raw)) return { ok: false, error: `${at} must be an object.`, field: "destinations" };
    const extraKey = Object.keys(raw).find((k) => !["code", "level", "note", "advisory"].includes(k));
    if (extraKey) return { ok: false, error: `Unknown field: ${at}.${extraKey}.`, field: "destinations" };
    const code = typeof raw.code === "string" ? raw.code.trim().toUpperCase() : "";
    if (!(code.length === 3 ? isKnownCity(code) : isCountryCode(code))) {
      return { ok: false, error: `${at}.code must be a known IATA city code (3 letters) or an ISO country code (2 letters).`, field: "destinations" };
    }
    if (parsed.some((d) => d.code === code)) return { ok: false, error: `${code} is listed twice.`, field: "destinations" };
    if (typeof raw.level !== "string" || !DESTINATION_LEVELS.includes(raw.level as RestrictedDestinationLevel)) {
      return { ok: false, error: `${at}.level must be one of ${DESTINATION_LEVELS.join(", ")}.`, field: "destinations" };
    }
    const note = text(raw.note, MAX_NOTE);
    if (!note) return { ok: false, error: `${at}.note must be 1–${MAX_NOTE} characters.`, field: "destinations" };
    let advisory: string | null = null;
    if (raw.advisory !== undefined && raw.advisory !== null && raw.advisory !== "") {
      const a = text(raw.advisory, MAX_NOTE);
      if (!a) return { ok: false, error: `${at}.advisory must be null or 1–${MAX_NOTE} characters.`, field: "destinations" };
      advisory = a;
    }
    parsed.push({ code, level: raw.level as RestrictedDestinationLevel, note, advisory });
  }
  return { ok: true, policy: { destinations: parsed } };
}

/** The list for the admin screen, with display names. */
export function restrictedDestinationsView(policy: RestrictedDestinationPolicy | null | undefined) {
  const rows = (policy?.destinations ?? []).map((d) => {
    const city = d.code.length === 3 ? CITIES.find((c) => c.iata === d.code) : undefined;
    return {
      ...d,
      advisory: d.advisory ?? null,
      scope: d.code.length === 3 ? "city" as const : "country" as const,
      name: city?.name ?? d.code,
      country: city?.country ?? (d.code.length === 2 ? d.code : null),
      knownCountry: d.code.length === 2 ? KNOWN_COUNTRIES.has(d.code) : true,
    };
  });
  return {
    configured: !!policy,
    levels: DESTINATION_LEVELS,
    destinations: rows,
    updatedAt: policy?.updatedAt ?? null,
    updatedBy: policy?.updatedBy ?? null,
  };
}
