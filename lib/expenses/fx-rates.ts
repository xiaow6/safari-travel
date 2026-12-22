/**
 * Reference exchange rates (round 9, O3). The administrator keeps a table of
 * daily rates: rand per one unit of a foreign currency, per date. No rate
 * service is contacted; the table holds only what an administrator typed.
 *
 * A foreign-currency receipt without a rand amount takes it from the table
 * (the latest rate of that currency on or before the receipt date, at most
 * LOOKBACK_DAYS earlier). A typed rand amount is kept as typed. Either way
 * the receipt records `fx`: where the rand amount came from ("table" or
 * "typed"), the rate and its date, and the table's rate beside a typed one
 * so finance can compare.
 *
 * Stored on Organization.referenceRates (no collection of its own).
 */
import type { Organization, ReceiptFx, ReferenceRate, User } from "../db/schema";
import { appendAudit, db } from "../db/store";
import { checkSettingsVersion, nextUpdatedAt } from "../org/settings-version";

/** A rate older than this many days before the receipt date is not used. */
export const LOOKBACK_DAYS = 7;
export const MAX_RATES = 5000;
export const MAX_CHANGES = 1000;
const MAX_RATE = 100_000;
const DAY_MS = 86_400_000;

const round2 = (value: number) => Math.round(value * 100) / 100;
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const isDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const sixDecimals = (value: number) => Math.abs(value * 1e6 - Math.round(value * 1e6)) < 1e-4;

const orgOf = (orgId: string) => db.state.organizations.find((org) => org.id === orgId);
const sorted = (rates: ReferenceRate[]) => [...rates].sort((a, b) => a.currency.localeCompare(b.currency) || b.date.localeCompare(a.date));

/** The rate for a currency on a date: the latest on or before it, within LOOKBACK_DAYS; null when none. */
export function referenceRate(orgId: string, currency: string, date: string): { rate: number; rateDate: string; ageDays: number } | null {
  if (currency === "ZAR" || !isDate(date)) return null;
  const earliest = new Date(Date.parse(`${date}T00:00:00Z`) - LOOKBACK_DAYS * DAY_MS).toISOString().slice(0, 10);
  let best: ReferenceRate | null = null;
  for (const row of orgOf(orgId)?.referenceRates?.rates ?? []) {
    if (row.currency !== currency || row.date > date || row.date < earliest) continue;
    if (!best || row.date > best.date) best = row;
  }
  if (!best) return null;
  return { rate: best.zarPerUnit, rateDate: best.date, ageDays: Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${best.date}T00:00:00Z`)) / DAY_MS) };
}

/**
 * Rand amount and its record for a foreign-currency receipt. `typedZar`
 * undefined/null: from the table (null when the table has no rate). A typed
 * amount equal to the table's conversion counts as from the table.
 */
export function convert(orgId: string, currency: string, date: string, amount: number, typedZar: number | null | undefined):
  { amountZar: number; fx: ReceiptFx } | { missing: true } {
  const found = referenceRate(orgId, currency, date);
  const fromTable = found ? round2(amount * found.rate) : null;
  if (typedZar === undefined || typedZar === null) {
    if (!found || fromTable === null) return { missing: true };
    return { amountZar: fromTable, fx: { source: "table", rate: found.rate, rateDate: found.rateDate, tableRate: found.rate, tableRateDate: found.rateDate } };
  }
  if (fromTable !== null && Math.abs(fromTable - typedZar) < 0.005) {
    return { amountZar: typedZar, fx: { source: "table", rate: found!.rate, rateDate: found!.rateDate, tableRate: found!.rate, tableRateDate: found!.rateDate } };
  }
  return {
    amountZar: typedZar,
    fx: { source: "typed", rate: round6(typedZar / amount), rateDate: date, tableRate: found?.rate ?? null, tableRateDate: found?.rateDate ?? null },
  };
}

export function ratesView(orgId: string) {
  const table = orgOf(orgId)?.referenceRates;
  const rates = sorted(table?.rates ?? []);
  const latest = new Map<string, ReferenceRate>();
  for (const row of rates) if (!latest.has(row.currency)) latest.set(row.currency, row);
  return {
    rates: rates.map(({ currency, date, zarPerUnit, note }) => ({ currency, date, zarPerUnit, note: note ?? null })),
    latest: [...latest.values()].map(({ currency, date, zarPerUnit }) => ({ currency, date, zarPerUnit })),
    lookbackDays: LOOKBACK_DAYS,
    source: "Entered by an administrator. Safiri does not fetch exchange rates." as const,
    updatedAt: table?.updatedAt ?? null,
    updatedBy: table?.updatedBy ?? null,
  };
}

export type RatesUpdate =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400 | 404; body: { error: string; field: string } }
  | { ok: false; response: Response };

/**
 * PATCH { updatedAt, set?: [{ currency, date, zarPerUnit, note? }],
 * remove?: [{ currency, date }] }. A set row replaces the same currency and
 * date. Call inside db.tx. Audited as admin:fx-rates:update.
 */
export function updateRates(admin: User, raw: Record<string, unknown>, currencies: readonly string[]): RatesUpdate {
  const org = orgOf(admin.orgId) as Organization | undefined;
  if (!org) return { ok: false, status: 404, body: { error: "organisation not found", field: "orgId" } };
  const version = checkSettingsVersion(raw, org.referenceRates?.updatedAt, () => ratesView(admin.orgId));
  if (!version.ok) return { ok: false, response: version.response };
  const body = version.body;
  const fail = (error: string, field: string): RatesUpdate => ({ ok: false, status: 400, body: { error, field } });
  const extra = Object.keys(body).find((key) => key !== "set" && key !== "remove");
  if (extra) return fail(`Unknown field: ${extra}.`, extra);
  const set = body.set ?? [];
  const remove = body.remove ?? [];
  if (!Array.isArray(set) || !Array.isArray(remove)) return fail("set and remove must be lists of rates.", Array.isArray(set) ? "remove" : "set");
  if (!set.length && !remove.length) return fail("Send at least one rate to set or remove.", "set");
  if (set.length + remove.length > MAX_CHANGES) return fail(`At most ${MAX_CHANGES} changes at once.`, "set");
  const foreign = currencies.filter((code) => code !== "ZAR");

  const rows = new Map((org.referenceRates?.rates ?? []).map((row) => [`${row.currency}|${row.date}`, row]));
  const changes: Array<{ currency: string; date: string; from: number | null; to: number | null }> = [];
  const now = new Date().toISOString();
  for (const [index, entry] of remove.entries()) {
    const at = `remove[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return fail(`${at} must be { currency, date }.`, "remove");
    const { currency, date } = entry as Record<string, unknown>;
    const key = `${currency}|${date}`;
    const existing = rows.get(key);
    if (!existing) return fail(`There is no rate for ${String(currency)} on ${String(date)} to remove.`, "remove");
    rows.delete(key);
    changes.push({ currency: existing.currency, date: existing.date, from: existing.zarPerUnit, to: null });
  }
  for (const [index, entry] of set.entries()) {
    const at = `set[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return fail(`${at} must be { currency, date, zarPerUnit }.`, "set");
    const { currency, date, zarPerUnit, note, ...rest } = entry as Record<string, unknown>;
    const unknown = Object.keys(rest)[0];
    if (unknown) return fail(`Unknown field in a rate: ${unknown}.`, "set");
    if (typeof currency !== "string" || !foreign.includes(currency)) return fail(`Currency must be one of ${foreign.join(", ")}.`, "set");
    if (!isDate(date)) return fail(`The date of the ${currency} rate must be a calendar date.`, "set");
    if (typeof zarPerUnit !== "number" || !Number.isFinite(zarPerUnit) || zarPerUnit <= 0 || zarPerUnit > MAX_RATE || !sixDecimals(zarPerUnit)) {
      return fail(`The ${currency} rate must be rand per one ${currency}: above 0, at most ${MAX_RATE}, at most six decimals.`, "set");
    }
    if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 200 || /[\u0000-\u001f\u007f]/.test(note))) {
      return fail("A rate's note must be at most 200 characters on one line.", "set");
    }
    const key = `${currency}|${date}`;
    const before = rows.get(key);
    const row: ReferenceRate = { currency, date, zarPerUnit, ...(typeof note === "string" && note.trim() ? { note: note.trim() } : {}), enteredBy: admin.id, enteredAt: now };
    if (before && before.zarPerUnit === zarPerUnit && (before.note ?? null) === (row.note ?? null)) continue;
    rows.set(key, row);
    changes.push({ currency, date, from: before?.zarPerUnit ?? null, to: zarPerUnit });
  }
  if (rows.size > MAX_RATES) return fail(`The table may hold at most ${MAX_RATES} rates; remove older ones first.`, "set");
  const deprecation = version.deprecation ? { deprecation: version.deprecation } : {};
  if (!changes.length) return { ok: true, body: { ...ratesView(admin.orgId), changed: 0, ...deprecation } };
  org.referenceRates = { rates: sorted([...rows.values()]), updatedAt: nextUpdatedAt(org.referenceRates?.updatedAt), updatedBy: admin.id };
  appendAudit({
    orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:fx-rates:update", subjectKind: "policy", subjectId: admin.orgId,
    payload: { changes: changes.slice(0, 200), changed: changes.length },
  });
  return { ok: true, body: { ...ratesView(admin.orgId), changed: changes.length, ...deprecation } };
}
