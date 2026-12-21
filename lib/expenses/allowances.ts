/**
 * Allowances: claim lines without a receipt.
 *
 * - Per diem (daily subsistence): one line per request, computed from the
 *   trip's days at the organisation's domestic or international daily rate in
 *   force on each day.
 * - Mileage (business use of a private vehicle): distance × the organisation's
 *   rate per kilometre in force on the travel date; route and vehicle noted.
 *
 * Rates are organisation settings an administrator maintains, each with an
 * effective-from date. Safiri ships no rates and presents none as official:
 * the administrator confirms them against the current SARS table. Neither
 * kind carries claimable VAT. Lines go through the expense queue (the rules
 * that apply to them), into the claim total and the journal like receipts.
 */
import { appendAudit, db, newId } from "../db/store";
import type { Receipt, Trip } from "../db/schema";
import { resolveCity } from "../agents/inventory-gen";
import {
  assertClaimOpenForAdd, auditSummary, EntryError, MAX_RECEIPT_AGE_DAYS, rescreen, round2, text, today, validDate,
} from "./entry";
import { recheckRule } from "./queue";
import { nextUpdatedAt } from "../org/settings-version";
import type { AllowanceDetails, AllowanceSettings, MileageRate, PerDiemRate } from "./types";

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export const ALLOWANCE_LABEL = "Confirm against the current SARS table";
export const ALLOWANCE_NOTICE =
  "These are your organisation's allowance rates, entered by an administrator. Safiri does not ship or check official rates: " +
  "confirm each rate and its effective date against the current SARS table (and your own policy) before employees claim against it.";

/** Format illustration only. Not applied anywhere and not SARS figures. */
export const ALLOWANCE_EXAMPLES = {
  label: "EXAMPLE ONLY — not SARS figures and not applied. Enter your organisation's confirmed rates.",
  perDiem: {
    domestic: [{ effectiveFrom: "2026-03-01", amountZarPerDay: 100, note: "example" }],
    international: [{ effectiveFrom: "2026-03-01", amountZarPerDay: 200, note: "example" }],
  },
  mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: 1, note: "example" }],
} as const;

const MAX_RATES = 50;
const MAX_PER_DAY = 100_000;
const MAX_PER_KM = 1_000;
const MAX_KM = 5_000;

export function allowanceSettings(orgId: string): AllowanceSettings {
  const stored = db.state.organizations.find((org) => org.id === orgId)?.allowances;
  return {
    perDiem: { domestic: [...(stored?.perDiem.domestic ?? [])], international: [...(stored?.perDiem.international ?? [])] },
    mileage: [...(stored?.mileage ?? [])],
    ...(stored?.updatedAt ? { updatedAt: stored.updatedAt } : {}),
    ...(stored?.updatedBy ? { updatedBy: stored.updatedBy } : {}),
  };
}

export function allowancesView(orgId: string) {
  const settings = allowanceSettings(orgId);
  return {
    label: ALLOWANCE_LABEL,
    notice: ALLOWANCE_NOTICE,
    perDiem: settings.perDiem,
    mileage: settings.mileage,
    configured: {
      perDiemDomestic: settings.perDiem.domestic.length > 0,
      perDiemInternational: settings.perDiem.international.length > 0,
      mileage: settings.mileage.length > 0,
    },
    updatedAt: settings.updatedAt ?? null,
    updatedBy: settings.updatedBy ?? null,
    examples: ALLOWANCE_EXAMPLES,
  };
}

const decimals = (value: number, places: number) => Math.abs(value * 10 ** places - Math.round(value * 10 ** places)) < 1e-6;

function parseRates<T extends PerDiemRate | MileageRate>(value: unknown, path: string, amountKey: "amountZarPerDay" | "ratePerKmZar"): T[] | string {
  if (!Array.isArray(value)) return `${path} must be a list of rates.`;
  if (value.length > MAX_RATES) return `${path} may hold at most ${MAX_RATES} rates.`;
  const seen = new Set<string>();
  const out: T[] = [];
  for (const [index, item] of value.entries()) {
    const at = `${path}[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) return `${at} must be an object.`;
    const entry = item as Record<string, unknown>;
    const extra = Object.keys(entry).find((key) => !["effectiveFrom", amountKey, "note"].includes(key));
    if (extra) return `Unknown field: ${at}.${extra}.`;
    if (!validDate(entry.effectiveFrom)) return `${at}.effectiveFrom must be a date as YYYY-MM-DD.`;
    if (seen.has(entry.effectiveFrom)) return `${path} has two rates from ${entry.effectiveFrom}.`;
    seen.add(entry.effectiveFrom);
    const amount = entry[amountKey];
    const [max, places] = amountKey === "amountZarPerDay" ? [MAX_PER_DAY, 2] : [MAX_PER_KM, 3];
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > max || !decimals(amount, places)) {
      return `${at}.${amountKey} must be above 0 and at most ${max}, with at most ${places} decimals.`;
    }
    if (entry.note !== undefined && !text(entry.note, 200)) return `${at}.note must be 1–200 characters.`;
    out.push({ effectiveFrom: entry.effectiveFrom, [amountKey]: amount, ...(typeof entry.note === "string" ? { note: entry.note.trim() } : {}) } as T);
  }
  return out.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
}

/**
 * PATCH body: { perDiem?: { domestic?: [...], international?: [...] }, mileage?: [...] }.
 * Each list given replaces the stored list. Must run inside db.tx.
 */
export function applyAllowancesPatch(orgId: string, body: Record<string, unknown>, adminId: string):
  { error: string; field: string } | { changes: Record<string, { from: unknown; to: unknown }> } {
  const extra = Object.keys(body).find((key) => key !== "perDiem" && key !== "mileage");
  if (extra) return { error: `Unknown field: ${extra}.`, field: extra };
  if (body.perDiem === undefined && body.mileage === undefined) return { error: "Send perDiem and/or mileage.", field: "perDiem" };
  const current = allowanceSettings(orgId);
  const next: AllowanceSettings = structuredClone({ perDiem: current.perDiem, mileage: current.mileage });
  if (body.perDiem !== undefined) {
    const perDiem = body.perDiem as Record<string, unknown>;
    if (!perDiem || typeof perDiem !== "object" || Array.isArray(perDiem)) return { error: "perDiem must be an object.", field: "perDiem" };
    const bad = Object.keys(perDiem).find((key) => key !== "domestic" && key !== "international");
    if (bad) return { error: `Unknown field: perDiem.${bad}.`, field: "perDiem" };
    if (Object.keys(perDiem).length === 0) return { error: "perDiem changes nothing.", field: "perDiem" };
    for (const region of ["domestic", "international"] as const) {
      if (perDiem[region] === undefined) continue;
      const parsed = parseRates<PerDiemRate>(perDiem[region], `perDiem.${region}`, "amountZarPerDay");
      if (typeof parsed === "string") return { error: parsed, field: `perDiem.${region}` };
      next.perDiem[region] = parsed;
    }
  }
  if (body.mileage !== undefined) {
    const parsed = parseRates<MileageRate>(body.mileage, "mileage", "ratePerKmZar");
    if (typeof parsed === "string") return { error: parsed, field: "mileage" };
    next.mileage = parsed;
  }
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const compare = (key: string, from: unknown, to: unknown) => {
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[key] = { from, to };
  };
  compare("perDiem.domestic", current.perDiem.domestic, next.perDiem.domestic);
  compare("perDiem.international", current.perDiem.international, next.perDiem.international);
  compare("mileage", current.mileage, next.mileage);
  if (Object.keys(changes).length) {
    const org = db.state.organizations.find((candidate) => candidate.id === orgId);
    if (!org) return { error: "organisation not found", field: "orgId" };
    org.allowances = { ...next, updatedAt: nextUpdatedAt(org.allowances?.updatedAt), updatedBy: adminId };
  }
  return { changes };
}

/** The rate in force on a date: the latest one whose effectiveFrom is on or before it. */
export function rateOn<T extends { effectiveFrom: string }>(rates: T[], date: string): T | undefined {
  return [...rates].filter((rate) => rate.effectiveFrom <= date).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
}

/* ------------------------------------------------------------------ */
/* Lines                                                               */
/* ------------------------------------------------------------------ */

const nowIso = () => new Date().toISOString();

/** Calendar days of the trip, first to last, inclusive (YYYY-MM-DD). */
export function tripDays(trip: Trip): string[] {
  const first = (trip.startDate ?? "").slice(0, 10);
  const last = (trip.endDate || trip.startDate || "").slice(0, 10);
  if (!validDate(first) || !validDate(last) || last < first) return [];
  const days: string[] = [];
  for (let ms = Date.parse(`${first}T00:00:00Z`); ms <= Date.parse(`${last}T00:00:00Z`) && days.length < 366; ms += 86_400_000) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

/** Domestic when the destination is in South Africa; undefined when it cannot be told. */
export function regionOf(trip: Trip): "domestic" | "international" | undefined {
  const city = resolveCity(trip.destination);
  if (!city) return undefined;
  return city.country === "ZA" ? "domestic" : "international";
}

function newLine(trip: Trip, actorId: string, fields: Pick<Receipt, "vendor" | "date" | "amountZar" | "category"> & { allowance: AllowanceDetails; description?: string }): Receipt {
  const at = nowIso();
  return {
    id: newId("RCPT"), tripId: trip.id, source: "allowance", status: "auto", currency: "ZAR", vatZar: 0,
    vendor: fields.vendor, date: fields.date, amountZar: fields.amountZar, category: fields.category, allowance: fields.allowance,
    ...(fields.description ? { description: fields.description } : {}),
    createdBy: actorId, createdAt: at, updatedBy: actorId, updatedAt: at,
  };
}

function finishLine(trip: Trip, line: Receipt, actorId: string, payload: Record<string, unknown>) {
  db.state.receipts.push(line);
  rescreen(trip, line, actorId);
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: `expense:allowance:add`, subjectKind: "receipt", subjectId: line.id,
    payload: { ...auditSummary(line), allowance: line.allowance, queued: line.review?.state ?? null, ...payload },
  });
}

export interface PerDiemRequest { dates?: unknown; region?: unknown; description?: unknown }

/** Adds a per-diem line. Must run inside db.tx. */
export function addPerDiem(trip: Trip, input: PerDiemRequest, actorId: string): { line: Receipt; rechecked: string[] } {
  assertClaimOpenForAdd(trip);
  const days = tripDays(trip);
  if (!days.length) throw new EntryError("This claim has no trip dates to compute a per diem from.", 409, undefined, "no_trip_dates");
  let dates = days;
  if (input.dates !== undefined) {
    if (!Array.isArray(input.dates) || input.dates.length === 0 || input.dates.length > days.length) throw new EntryError("dates must be a list of the trip's days.", 400, "dates");
    if (input.dates.some((date) => !validDate(date) || !days.includes(date))) throw new EntryError(`dates must be days of the trip (${days[0]} to ${days[days.length - 1]}).`, 400, "dates");
    if (new Set(input.dates).size !== input.dates.length) throw new EntryError("dates lists a day twice.", 400, "dates");
    dates = [...(input.dates as string[])].sort();
  }
  const now = today();
  const future = dates.filter((date) => date > now);
  if (future.length) throw new EntryError(`A per diem cannot be claimed for days after today (${future.join(", ")}).`, 400, "dates");
  if (input.region !== undefined && input.region !== "domestic" && input.region !== "international") throw new EntryError("region must be domestic or international.", 400, "region");
  const region = (input.region as "domestic" | "international" | undefined) ?? regionOf(trip);
  if (!region) throw new EntryError("The destination's country is not known; send region: domestic or international.", 400, "region");
  if (input.description !== undefined && !text(input.description, 500)) throw new EntryError("description must be 1–500 characters.", 400, "description");

  const claimed = new Set(db.state.receipts
    .filter((line) => line.tripId === trip.id && line.allowance?.kind === "per-diem" && line.resolution !== "personal")
    .flatMap((line) => (line.allowance as Extract<AllowanceDetails, { kind: "per-diem" }>).days.map((day) => day.date)));
  const overlap = dates.filter((date) => claimed.has(date));
  if (overlap.length) throw new EntryError(`A per diem is already claimed for ${overlap.join(", ")}.`, 409, "dates", "per_diem_overlap");

  const rates = allowanceSettings(trip.orgId).perDiem[region];
  const priced = dates.map((date) => ({ date, rate: rateOn(rates, date) }));
  const missing = priced.filter((day) => !day.rate).map((day) => day.date);
  if (missing.length) {
    throw new EntryError(`No ${region} per-diem rate is set for ${missing.join(", ")}. An administrator must enter the organisation's rate first.`, 409, undefined, "no_rate");
  }
  const breakdown = priced.map(({ date, rate }) => ({ date, rateZar: rate!.amountZarPerDay, effectiveFrom: rate!.effectiveFrom }));
  const amountZar = round2(breakdown.reduce((sum, day) => sum + day.rateZar, 0));
  const line = newLine(trip, actorId, {
    vendor: `Per diem · ${region} · ${dates.length} day${dates.length === 1 ? "" : "s"}`,
    date: dates[0], amountZar, category: "meals",
    allowance: { kind: "per-diem", region, days: breakdown },
    ...(typeof input.description === "string" ? { description: input.description.trim() } : {}),
  });
  finishLine(trip, line, actorId, {});
  // Meals already on the claim for these days are now covered by the per diem.
  const rechecked = recheckRule(trip, actorId, "per-diem-meals", { key: "per-diem-added", after: "a per diem was added for that day" });
  return { line, rechecked };
}

export interface MileageRequest { date?: unknown; distanceKm?: unknown; route?: unknown; vehicle?: unknown; description?: unknown }

/** Adds a mileage line. Must run inside db.tx. */
export function addMileage(trip: Trip, input: MileageRequest, actorId: string): { line: Receipt } {
  assertClaimOpenForAdd(trip);
  if (!validDate(input.date)) throw new EntryError("date must be a calendar date as YYYY-MM-DD.", 400, "date");
  const now = today();
  if (input.date > now) throw new EntryError(`date cannot be after today (${now}).`, 400, "date");
  const oldest = new Date(Date.parse(`${now}T00:00:00Z`) - MAX_RECEIPT_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (input.date < oldest) throw new EntryError(`date cannot be more than ${MAX_RECEIPT_AGE_DAYS} days ago.`, 400, "date");
  const km = input.distanceKm;
  if (typeof km !== "number" || !Number.isFinite(km) || km <= 0 || km > MAX_KM || !decimals(km, 1)) {
    throw new EntryError(`distanceKm must be above 0 and at most ${MAX_KM}, with at most one decimal.`, 400, "distanceKm");
  }
  if (!text(input.route, 200) || (input.route as string).trim().length < 3) throw new EntryError("route (from → to, 3–200 characters) is required.", 400, "route");
  if (!text(input.vehicle, 120)) throw new EntryError("vehicle (a note on the vehicle used, 1–120 characters) is required.", 400, "vehicle");
  if (input.description !== undefined && !text(input.description, 500)) throw new EntryError("description must be 1–500 characters.", 400, "description");
  const rate = rateOn(allowanceSettings(trip.orgId).mileage, input.date);
  if (!rate) throw new EntryError(`No mileage rate is set for ${input.date}. An administrator must enter the organisation's rate first.`, 409, undefined, "no_rate");
  const route = (input.route as string).trim();
  const vehicle = (input.vehicle as string).trim();
  const line = newLine(trip, actorId, {
    vendor: `Mileage · ${km} km · ${route}`,
    date: input.date, amountZar: round2(km * rate.ratePerKmZar), category: "ground",
    allowance: { kind: "mileage", date: input.date, distanceKm: km, route, vehicle, ratePerKmZar: rate.ratePerKmZar, effectiveFrom: rate.effectiveFrom },
    ...(typeof input.description === "string" ? { description: input.description.trim() } : {}),
  });
  finishLine(trip, line, actorId, {});
  return { line };
}
