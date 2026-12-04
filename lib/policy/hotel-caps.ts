/**
 * Hotel caps by city and season (Navan study R4): ZAR per room per night.
 *
 * A night's cap is, in order: the city's cap for the season the night falls
 * in, the city's "standard" cap, the organisation's default cap. A night with
 * none of these has no cap, and then the stay is not capped (the hotel-band
 * flag from inventory still applies).
 *
 * Pure: no store, no clock. The organisation's caps are read in ./trip.ts;
 * the admin API (app/api/admin/hotel-caps) validates with parseHotelCapPolicy.
 */
import type { HotelCapCity, HotelCapPolicy, HotelCapSeason } from "../db/schema";

export const STANDARD_SEASON = "standard";
export const MAX_NIGHTLY_CAP_ZAR = 1_000_000;
const MAX_SEASONS = 12;
const MAX_CITIES = 300;
const DAY_MS = 86_400_000;

export interface NightCap {
  /** YYYY-MM-DD of the night (check-in day of that night). */
  date: string;
  /** Season id that applied, or "standard"/"default". */
  season: string;
  capZar: number;
  source: "city-season" | "city-standard" | "default";
}

export interface StayCap {
  city: string;
  nights: NightCap[];
  rooms: number;
  /** Σ nightly caps × rooms. */
  allowedZar: number;
}

const monthDay = (date: string) => date.slice(5, 10);

/** Is month-day `md` inside the inclusive range, which may wrap the year end? */
export function inSeason(md: string, season: Pick<HotelCapSeason, "from" | "to">): boolean {
  return season.from <= season.to ? md >= season.from && md <= season.to : md >= season.from || md <= season.to;
}

export function seasonFor(policy: HotelCapPolicy, date: string): HotelCapSeason | undefined {
  const md = monthDay(date);
  return policy.seasons.find((season) => inSeason(md, season));
}

/** The cap for one night in one city, or undefined when nothing caps it. */
export function nightlyCap(policy: HotelCapPolicy | null | undefined, city: string, date: string): NightCap | undefined {
  if (!policy) return undefined;
  const row = policy.cities.find((c) => c.city === city.toUpperCase());
  const season = seasonFor(policy, date);
  const seasonal = season ? row?.caps[season.id] : undefined;
  if (typeof seasonal === "number") return { date, season: season!.id, capZar: seasonal, source: "city-season" };
  const standard = row?.caps[STANDARD_SEASON];
  if (typeof standard === "number") return { date, season: season?.id ?? STANDARD_SEASON, capZar: standard, source: "city-standard" };
  if (typeof policy.defaultNightlyCapZar === "number") return { date, season: season?.id ?? STANDARD_SEASON, capZar: policy.defaultNightlyCapZar, source: "default" };
  return undefined;
}

/** The cap for a whole stay, or undefined when any night has no cap. */
export function stayCap(policy: HotelCapPolicy | null | undefined, stay: { city: string; checkIn: string; nights: number; rooms: number }): StayCap | undefined {
  if (!policy || !stay.city || !/^\d{4}-\d{2}-\d{2}/.test(stay.checkIn) || !(stay.nights > 0)) return undefined;
  const start = Date.parse(`${stay.checkIn.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start)) return undefined;
  const nights: NightCap[] = [];
  for (let i = 0; i < stay.nights; i += 1) {
    const cap = nightlyCap(policy, stay.city, new Date(start + i * DAY_MS).toISOString().slice(0, 10));
    if (!cap) return undefined;
    nights.push(cap);
  }
  const rooms = Math.max(1, stay.rooms);
  return { city: stay.city.toUpperCase(), nights, rooms, allowedZar: nights.reduce((sum, n) => sum + n.capZar, 0) * rooms };
}

/* ------------------------------------------------------------------ */
/* Admin input                                                          */
/* ------------------------------------------------------------------ */

export type ParseResult = { ok: true; policy: HotelCapPolicy } | { ok: false; error: string; field: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const validMonthDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{2}-\d{2}$/.test(v)) return false;
  const [m, d] = v.split("-").map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
};
const validCap = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_NIGHTLY_CAP_ZAR);

/**
 * Validate a full replacement { defaultNightlyCapZar, seasons, cities }.
 * Unknown keys, overlapping seasons, unknown season ids in a city row and
 * duplicate cities are refused. `isCity` says whether a code is a known city.
 */
export function parseHotelCapPolicy(body: unknown, isCity: (code: string) => boolean): ParseResult {
  if (!isObject(body)) return { ok: false, error: "Body must be an object.", field: "" };
  const extra = Object.keys(body).find((k) => !["defaultNightlyCapZar", "seasons", "cities"].includes(k));
  if (extra) return { ok: false, error: `Unknown field: ${extra}.`, field: extra };
  const { defaultNightlyCapZar = null, seasons = [], cities = [] } = body;
  if (!validCap(defaultNightlyCapZar)) return { ok: false, error: `defaultNightlyCapZar must be null or a number above 0 and at most ${MAX_NIGHTLY_CAP_ZAR}.`, field: "defaultNightlyCapZar" };
  if (!Array.isArray(seasons) || seasons.length > MAX_SEASONS) return { ok: false, error: `seasons must be a list of at most ${MAX_SEASONS}.`, field: "seasons" };
  if (!Array.isArray(cities) || cities.length > MAX_CITIES) return { ok: false, error: `cities must be a list of at most ${MAX_CITIES}.`, field: "cities" };

  const parsedSeasons: HotelCapSeason[] = [];
  for (const [i, raw] of seasons.entries()) {
    const at = `seasons[${i}]`;
    if (!isObject(raw)) return { ok: false, error: `${at} must be an object.`, field: "seasons" };
    const extraKey = Object.keys(raw).find((k) => !["id", "label", "from", "to"].includes(k));
    if (extraKey) return { ok: false, error: `Unknown field: ${at}.${extraKey}.`, field: "seasons" };
    const { id, label, from, to } = raw;
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(id) || id === STANDARD_SEASON) {
      return { ok: false, error: `${at}.id must be 1–31 lower-case letters, digits or dashes, and not "${STANDARD_SEASON}".`, field: "seasons" };
    }
    if (parsedSeasons.some((s) => s.id === id)) return { ok: false, error: `Season id "${id}" is used twice.`, field: "seasons" };
    if (typeof label !== "string" || !label.trim() || label.length > 60) return { ok: false, error: `${at}.label must be 1–60 characters.`, field: "seasons" };
    if (!validMonthDay(from) || !validMonthDay(to)) return { ok: false, error: `${at}.from and .to must be month-days "MM-DD".`, field: "seasons" };
    const season = { id, label: label.trim(), from, to };
    const clash = parsedSeasons.find((other) => overlaps(other, season));
    if (clash) return { ok: false, error: `Season "${id}" overlaps "${clash.id}"; a night can be in one season only.`, field: "seasons" };
    parsedSeasons.push(season);
  }
  const seasonIds = new Set([STANDARD_SEASON, ...parsedSeasons.map((s) => s.id)]);

  const parsedCities: HotelCapCity[] = [];
  for (const [i, raw] of cities.entries()) {
    const at = `cities[${i}]`;
    if (!isObject(raw)) return { ok: false, error: `${at} must be an object.`, field: "cities" };
    const extraKey = Object.keys(raw).find((k) => !["city", "caps"].includes(k));
    if (extraKey) return { ok: false, error: `Unknown field: ${at}.${extraKey}.`, field: "cities" };
    const code = typeof raw.city === "string" ? raw.city.trim().toUpperCase() : "";
    if (!/^[A-Z]{3}$/.test(code) || !isCity(code)) return { ok: false, error: `${at}.city must be a known IATA city code.`, field: "cities" };
    if (parsedCities.some((c) => c.city === code)) return { ok: false, error: `City ${code} is listed twice.`, field: "cities" };
    if (!isObject(raw.caps)) return { ok: false, error: `${at}.caps must be an object of season id → ZAR per night.`, field: "cities" };
    const caps: Record<string, number | null> = {};
    for (const [seasonId, cap] of Object.entries(raw.caps)) {
      if (!seasonIds.has(seasonId)) return { ok: false, error: `${at}.caps names unknown season "${seasonId}".`, field: "cities" };
      if (!validCap(cap)) return { ok: false, error: `${at}.caps.${seasonId} must be null or a number above 0 and at most ${MAX_NIGHTLY_CAP_ZAR}.`, field: "cities" };
      caps[seasonId] = cap;
    }
    parsedCities.push({ city: code, caps });
  }
  return { ok: true, policy: { defaultNightlyCapZar, seasons: parsedSeasons, cities: parsedCities } };
}

/** Do two month-day ranges share a day? Checked on a non-leap year plus 29 Feb. */
function overlaps(a: Pick<HotelCapSeason, "from" | "to">, b: Pick<HotelCapSeason, "from" | "to">): boolean {
  for (let ms = Date.UTC(2024, 0, 1); ms < Date.UTC(2025, 0, 1); ms += DAY_MS) {
    const md = new Date(ms).toISOString().slice(5, 10);
    if (inSeason(md, a) && inSeason(md, b)) return true;
  }
  return false;
}

/**
 * The caps as a table for the admin screen: one column per season (standard
 * first), one row per city. `effective` fills each cell with what a night in
 * that season actually gets (city cap, else standard, else default).
 */
export function hotelCapsTable(policy: HotelCapPolicy | undefined, cityName: (code: string) => string | undefined) {
  if (!policy) {
    return { configured: false, defaultNightlyCapZar: null, seasons: [], columns: [{ id: STANDARD_SEASON, label: "Standard", from: null, to: null }], rows: [], updatedAt: null, updatedBy: null };
  }
  const columns = [
    { id: STANDARD_SEASON, label: "Standard", from: null as string | null, to: null as string | null },
    ...policy.seasons.map((s) => ({ id: s.id, label: s.label, from: s.from as string | null, to: s.to as string | null })),
  ];
  const rows = policy.cities.map((row) => {
    const caps = Object.fromEntries(columns.map((c) => [c.id, row.caps[c.id] ?? null]));
    const effective = Object.fromEntries(columns.map((c) => {
      const own = row.caps[c.id];
      const value = typeof own === "number" ? own : typeof row.caps[STANDARD_SEASON] === "number" ? row.caps[STANDARD_SEASON] : policy.defaultNightlyCapZar;
      return [c.id, value ?? null];
    }));
    return { city: row.city, cityName: cityName(row.city) ?? row.city, caps, effective };
  });
  return {
    configured: true,
    defaultNightlyCapZar: policy.defaultNightlyCapZar,
    seasons: policy.seasons,
    columns,
    rows,
    updatedAt: policy.updatedAt ?? null,
    updatedBy: policy.updatedBy ?? null,
  };
}
