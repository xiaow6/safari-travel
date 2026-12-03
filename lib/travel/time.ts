/**
 * Local dates and times with time zones for travel inventory.
 *
 * Inventory states departure and arrival as local HH:MM at each airport.
 * These helpers attach the calendar date and the airport's IANA time zone,
 * so a schedule can also be expressed as a full ISO 8601 time with offset
 * (e.g. 2026-09-22T07:25:00+02:00), including arrivals on a later day.
 */

import { resolveCity } from "../agents/inventory-gen";
import { getDemoNow, getRuntimeMode } from "../server/config";

/** IANA zone for every city in the inventory directory (lib/agents/inventory-gen.ts). */
const TIME_ZONES: Record<string, string> = {
  JNB: "Africa/Johannesburg", CPT: "Africa/Johannesburg", DUR: "Africa/Johannesburg", PLZ: "Africa/Johannesburg", GRJ: "Africa/Johannesburg",
  LOS: "Africa/Lagos", NBO: "Africa/Nairobi", CAI: "Africa/Cairo", CMN: "Africa/Casablanca", ADD: "Africa/Addis_Ababa",
  PEK: "Asia/Shanghai", PVG: "Asia/Shanghai", HGH: "Asia/Shanghai", CAN: "Asia/Shanghai", SZX: "Asia/Shanghai", CTU: "Asia/Shanghai",
  HKG: "Asia/Hong_Kong", SIN: "Asia/Singapore", BKK: "Asia/Bangkok", KUL: "Asia/Kuala_Lumpur", NRT: "Asia/Tokyo", ICN: "Asia/Seoul",
  DEL: "Asia/Kolkata", BOM: "Asia/Kolkata",
  LHR: "Europe/London", CDG: "Europe/Paris", FRA: "Europe/Berlin", AMS: "Europe/Amsterdam", MAD: "Europe/Madrid", ZRH: "Europe/Zurich",
  IST: "Europe/Istanbul", DXB: "Asia/Dubai", AUH: "Asia/Dubai", DOH: "Asia/Qatar",
  JFK: "America/New_York", LAX: "America/Los_Angeles", SFO: "America/Los_Angeles", YYZ: "America/Toronto",
  SYD: "Australia/Sydney", MEL: "Australia/Melbourne",
};

const DAY_MS = 86_400_000;

/** IANA time zone of an airport/city code or name; UTC when unknown. */
export function timeZoneOf(place: string): string {
  const iata = resolveCity(place)?.iata ?? place.toUpperCase();
  return TIME_ZONES[iata] ?? "UTC";
}

/** Business "now": the fixed demo calendar in demo mode, the real clock otherwise. */
export function businessNowMs(): number {
  return getRuntimeMode().mode === "demo" ? getDemoNow().getTime() : Date.now();
}

/** Default travel date for searches that name none: one week after the business date. */
export function defaultTravelDate(): string {
  return addDays(new Date(businessNowMs()).toISOString().slice(0, 10), 7);
}

/** YYYY-MM-DD from a date or a full ISO timestamp; throws on anything else. */
export function isoDate(value: unknown, field = "date"): string {
  const text = typeof value === "string" ? value.trim().slice(0, 10) : "";
  const parsed = Date.parse(`${text}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== text) {
    throw new Error(`${field} must be an ISO date (YYYY-MM-DD).`);
  }
  return text;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);
}

/** Offset of `timeZone` from UTC, in minutes, at the given instant. */
function offsetMinutes(timeZone: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((local - Math.floor(utcMs / 1000) * 1000) / 60_000);
}

/** UTC instant of a local date and HH:MM in a time zone. */
export function zonedInstant(date: string, hhmm: string, timeZone: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const naive = Date.parse(`${date}T00:00:00.000Z`) + (h * 60 + m) * 60_000;
  let instant = naive - offsetMinutes(timeZone, naive) * 60_000;
  instant = naive - offsetMinutes(timeZone, instant) * 60_000;
  return instant;
}

/** ISO 8601 local time with offset, e.g. 2026-09-22T07:25:00+02:00. */
export function zonedIso(date: string, hhmm: string, timeZone: string): string {
  const offset = offsetMinutes(timeZone, zonedInstant(date, hhmm, timeZone));
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${date}T${hhmm}:00${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export interface FlightSchedule {
  departureDate: string;
  arrivalDate: string;
  /** Calendar days between local departure and local arrival dates. */
  arrivalDayOffset: number;
  departureAt: string;
  arrivalAt: string;
  departureTimeZone: string;
  arrivalTimeZone: string;
}

/**
 * Dated schedule for a flight given local HH:MM times and block time. The
 * arrival date is the one whose local arrival time lies closest to departure
 * plus duration, so overnight and date-line flights get the right day while
 * the published local times stay as they are.
 */
export function flightSchedule(input: {
  from: string; to: string; departureDate: string; depTime: string; arrTime: string; durationMinutes: number;
}): FlightSchedule {
  const departureTimeZone = timeZoneOf(input.from);
  const arrivalTimeZone = timeZoneOf(input.to);
  const expected = zonedInstant(input.departureDate, input.depTime, departureTimeZone) + input.durationMinutes * 60_000;
  let best = 0;
  let bestGap = Infinity;
  for (const k of [-1, 0, 1, 2]) {
    const gap = Math.abs(zonedInstant(addDays(input.departureDate, k), input.arrTime, arrivalTimeZone) - expected);
    if (gap < bestGap) { best = k; bestGap = gap; }
  }
  const arrivalDate = addDays(input.departureDate, best);
  return {
    departureDate: input.departureDate,
    arrivalDate,
    arrivalDayOffset: best,
    departureAt: zonedIso(input.departureDate, input.depTime, departureTimeZone),
    arrivalAt: zonedIso(arrivalDate, input.arrTime, arrivalTimeZone),
    departureTimeZone,
    arrivalTimeZone,
  };
}
