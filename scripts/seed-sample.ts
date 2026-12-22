/**
 * Sample pilot organisation with about six months of travel history, so
 * reports, approval inboxes and the expense queue have something to show.
 *
 *   npm run seed:sample -- [--seed <n>] [--end-month YYYY-MM] [--force]
 *
 * Works on whatever store the app uses (SAFIRI_DATA_FILE or DATABASE_URL);
 * stop the application first (one process per store). Refuses a store that
 * already has trips unless --force. The same seed and end month give the
 * same organisation, people, trips, amounts, decisions and receipts; random
 * tokens, receipt-file keys and audit hashes differ between runs.
 *
 * Everything goes through the application's own functions and routes, the
 * way people would use them:
 *   - organisation and first administrator: createOrg / createAdmin (scripts);
 *   - people, approval routing and hotel caps: POST /api/admin/users, PATCH
 *     /api/admin/approval-policy, PUT /api/admin/hotel-caps (signed in as that administrator);
 *   - trips: POST /api/trips/start and /api/trips/{id}/advance (demonstration
 *     sign-in, acting as the labelled person at each gate), so policy results,
 *     justifications, approval routes, simulated booking and payment come
 *     from the runner;
 *   - expense claims: POST /api/trips/start (pipeline expense) and
 *     /api/expenses/receipts, submitted by the owner with
 *     /api/trips/{id}/advance (review-flags), then /review, /respond, signed
 *     in as the owner and as finance. The last claim stays an unsubmitted
 *     draft, which finance does not see. Claims on trips abroad carry one
 *     receipt in the local currency, converted at the reference rate;
 *   - cost centre names and the reference exchange rates (weekly, for the
 *     currencies of those receipts, and USD): PATCH /api/admin/cost-centres/{id},
 *     PATCH /api/admin/fx-rates;
 *   - the travel desk: PATCH /api/admin/users/{id} { travelDesk } for Pieter
 *     van Wyk, then signed in as him the travel-desk routes on two trips of
 *     the last month: one fully issued with supplier references, one with a
 *     price above the tolerance waiting for the approver's decision;
 *   - feedback: POST /api/feedback as three people, one note marked handled
 *     with PATCH /api/admin/feedback/{id}.
 * Two exceptions write records directly, because no route exists for them:
 * the extra cost centres (createOrg makes one) and the organisation's
 * `sampleData` marker. Both are written in a transaction with an audit entry.
 *
 * Time. Payment settlement, approval decisions, audit entries and receipt
 * dates must fall in their own months, but several are stamped with the real
 * clock inside files this script may not change:
 *   lib/providers/demo/payment.ts       settledAt: new Date()
 *   lib/providers/fulfilment.ts          settledAt fallback: new Date()
 *   lib/pipeline/runner.ts               decidedAt / createdAt / updatedAt / ranAt: new Date()
 *   lib/db/store.ts (appendAudit)        at: new Date()
 *   lib/expenses/*                       review history timestamps: new Date()
 * Injectable clocks cover the rest (SAFIRI_DEMO_DATE for the business
 * calendar, setProviderClock for quotes and holds). So inside this process
 * only, the global Date is replaced by a virtual clock that the script sets
 * before each step (and that ticks 1 ms per reading). Nothing outside this
 * process is affected; the application itself never runs with it.
 *
 * Relative to today (round 12). Under the real business calendar (a pilot:
 * SAFIRI_AUTH_MODE=required, or SAFIRI_CALENDAR=real) the six months of
 * history stay as above, ending last month, and a "today" phase is added at
 * the end, dated from the day the script runs: one trip under way now, four
 * departing in the next two weeks, two next month (all booked), the three
 * trips awaiting approval submitted in the last two days for later travel,
 * and the travel desk working on the upcoming trips instead of last month's.
 * Nothing in that phase is later than the moment the script runs. Under the
 * demonstration calendar the organisation is exactly as before (the test
 * suites lock it), so every total holds.
 *
 * Removing the data: the audit log is append-only (in Postgres a trigger
 * refuses deletes), so sample data is not deleted in place. Seed a store of
 * its own (a fresh SAFIRI_DATA_FILE or database), or take a backup first
 * (npm run backup) and restore it to remove the sample (npm run restore).
 */
import { appendAudit, db } from "../lib/db/store";
import type { CostCentre, Trip, User } from "../lib/db/schema";
import { bootStore, shutdownStore } from "../lib/server/bootstrap";
import { createOrg } from "./create-org";
import { createAdmin } from "./create-admin";
import { setBusinessClock } from "../lib/pipeline/clock";
import { sendOverdueReminders } from "../lib/org/approval-sla";
import { businessCalendar } from "../lib/pipeline/calendar";

/* ------------------------------------------------------------------ */
/* Virtual clock (this process only)                                    */
/* ------------------------------------------------------------------ */

const RealDate = Date;
let virtualMs: number | null = null;
/** Relative mode: no step may be later than when the script runs (set in seedSample). */
let clockCeiling: number | null = null;

function installVirtualClock() {
  class VirtualDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(readClock());
      else super(...(args as [string]));
    }
    static now() { return readClock(); }
  }
  globalThis.Date = VirtualDate as DateConstructor;
}

function readClock(): number {
  if (virtualMs === null) return RealDate.now();
  virtualMs += 1;
  return virtualMs;
}

function uninstallVirtualClock() {
  globalThis.Date = RealDate;
  virtualMs = null;
}

/**
 * The one place the seeder moves time: the business calendar
 * (SAFIRI_DEMO_DATE) and this process's virtual clock. When the application
 * gets an injectable business clock for settlement, decisions and
 * submissions, set it here as well; the virtual clock is then needed only for
 * the stamps that clock does not cover (audit entries, record created/updated
 * times, receipt review history, notification outbox rows).
 */
function setClock(ms: number) {
  if (clockCeiling !== null && ms > clockCeiling) ms = clockCeiling;
  virtualMs = ms;
  process.env.SAFIRI_DEMO_DATE = new RealDate(ms + 2 * 3600_000).toISOString().slice(0, 10);
}

/** Set business date and clock to a South African local time. */
function at(day: string, hhmm = "09:00") {
  setClock(RealDate.parse(`${day}T${hhmm}:00.000+02:00`));
}

function atMs(ms: number) {
  setClock(ms);
}

/** 10:00 SA time `days` calendar days after `ms`, moved past a weekend. */
function morningAfter(ms: number, days: number): number {
  let date = new RealDate(ms + 2 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
  while ([0, 6].includes(new RealDate(`${date}T00:00:00Z`).getUTCDay())) date = addDays(date, 1);
  return RealDate.parse(`${date}T10:00:00.000+02:00`);
}

/** `minutes` later, moved to 08:30 the next weekday if that falls outside 08:00–17:00 SA time. */
function officeHoursAfter(ms: number, minutes: number): number {
  let next = ms + minutes * 60_000;
  const sa = new RealDate(next + 2 * 3600_000);
  const hour = sa.getUTCHours();
  if (hour >= 17 || hour < 8) {
    const day = new RealDate(RealDate.UTC(sa.getUTCFullYear(), sa.getUTCMonth(), sa.getUTCDate() + (hour >= 17 ? 1 : 0)));
    while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() + 1);
    next = RealDate.parse(`${day.toISOString().slice(0, 10)}T08:30:00.000+02:00`) + (minutes % 60) * 60_000;
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Deterministic randomness                                             */
/* ------------------------------------------------------------------ */

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0x1_0000_0000;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)],
    vary: (amount: number, pct: number) => Math.round(amount * (1 + (next() * 2 - 1) * pct) / 10) * 10,
    bytes: (n: number) => Uint8Array.from({ length: n }, () => Math.floor(next() * 256)),
  };
}

/* ------------------------------------------------------------------ */
/* Options                                                              */
/* ------------------------------------------------------------------ */

export interface SeedSampleOptions {
  seed: number;
  /** Last full month of history (YYYY-MM); trips in flight are added in the month after. */
  endMonth: string;
  force?: boolean;
  /**
   * Add trips dated from today (see the header). Default: when the real
   * business calendar applies. `now` is the moment taken as today (tests).
   */
  relativeToday?: boolean;
  now?: number;
  log?: (line: string) => void;
}

export class UsageError extends Error {}

export const SAMPLE_ORG_ID = "ORG-sample-kopano";
export const SAMPLE_EMAIL_DOMAIN = "kopano-sample.example";
const USAGE = "Usage: npm run seed:sample -- [--seed <n>] [--end-month YYYY-MM] [--force]";

export function previousSaMonth(nowMs = RealDate.now()): string {
  const sa = new RealDate(nowMs + 2 * 3600_000);
  const index = sa.getUTCFullYear() * 12 + sa.getUTCMonth() - 1;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function parseArgs(argv: readonly string[]): SeedSampleOptions {
  const options: SeedSampleOptions = { seed: 7, endMonth: previousSaMonth() };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--force") { options.force = true; continue; }
    const value = argv[i + 1];
    if (value === undefined) throw new UsageError(`${flag} needs a value.\n${USAGE}`);
    if (flag === "--seed") {
      if (!/^\d{1,9}$/.test(value)) throw new UsageError("--seed must be a whole number.");
      options.seed = Number(value);
    } else if (flag === "--end-month") {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new UsageError("--end-month must be YYYY-MM.");
      options.endMonth = value;
    } else throw new UsageError(`Unknown argument: ${flag}\n${USAGE}`);
    i += 1;
  }
  return options;
}

/* ------------------------------------------------------------------ */
/* Calling routes in process                                            */
/* ------------------------------------------------------------------ */

type Json = Record<string, any>;
type Routes = Awaited<ReturnType<typeof loadRoutes>>;

async function loadRoutes() {
  return {
    users: await import("../app/api/admin/users/route"),
    organisation: await import("../app/api/admin/organisation/route"),
    policy: await import("../app/api/admin/approval-policy/route"),
    hotelCaps: await import("../app/api/admin/hotel-caps/route"),
    approvalSla: await import("../app/api/admin/approval-sla/route"),
    allowanceRates: await import("../app/api/admin/allowances/route"),
    allowances: await import("../app/api/expenses/allowances/route"),
    start: await import("../app/api/trips/start/route"),
    advance: await import("../app/api/trips/[id]/advance/route"),
    receipts: await import("../app/api/expenses/receipts/route"),
    review: await import("../app/api/expenses/review/route"),
    respond: await import("../app/api/expenses/respond/route"),
    costCentres: await import("../app/api/admin/cost-centres/route"),
    costCentre: await import("../app/api/admin/cost-centres/[id]/route"),
    fxRates: await import("../app/api/admin/fx-rates/route"),
    user: await import("../app/api/admin/users/[id]/route"),
    deskTrips: await import("../app/api/travel-desk/trips/route"),
    deskItem: await import("../app/api/travel-desk/trips/[id]/items/[key]/route"),
    deskIssue: await import("../app/api/travel-desk/trips/[id]/items/[key]/issue/route"),
    feedback: await import("../app/api/feedback/route"),
    feedbackNote: await import("../app/api/admin/feedback/[id]/route"),
    session: await import("../lib/auth/session"),
  };
}

const BASE = "http://sample.local";

async function call(handler: (req: Request, ctx?: any) => Promise<Response>, init: { method?: string; path?: string; body?: unknown; form?: FormData; cookie?: string; id?: string; key?: string }): Promise<{ status: number; body: Json }> {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.cookie = init.cookie;
  let body: BodyInit | undefined;
  if (init.form) body = init.form;
  else if (init.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(init.body); }
  const req = new Request(`${BASE}${init.path ?? "/api"}`, { method: init.method ?? "POST", headers, body });
  const res = init.id !== undefined ? await handler(req, { params: Promise.resolve(init.key !== undefined ? { id: init.id, key: init.key } : { id: init.id }) }) : await handler(req);
  const text = await res.text();
  let parsed: Json = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  return { status: res.status, body: parsed };
}

function expectOk(result: { status: number; body: Json }, what: string) {
  if (result.status >= 300) throw new Error(`${what} failed (${result.status}): ${result.body.error ?? JSON.stringify(result.body).slice(0, 300)}`);
  return result.body;
}

/** Run with real sign-in as a person; the session is revoked afterwards. */
async function asSignedIn<T>(routes: Routes, userId: string, fn: (cookie: string) => Promise<T>): Promise<T> {
  const previous = process.env.SAFIRI_AUTH_MODE;
  process.env.SAFIRI_AUTH_MODE = "required";
  const { token } = routes.session.createSession(userId);
  try {
    return await fn(`${routes.session.SESSION_COOKIE}=${token}`);
  } finally {
    routes.session.revokeSession(token);
    if (previous === undefined) delete process.env.SAFIRI_AUTH_MODE;
    else process.env.SAFIRI_AUTH_MODE = previous;
  }
}

/** Demonstration sign-in: the labelled person acts through actorId. */
async function asDemo<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.SAFIRI_AUTH_MODE;
  process.env.SAFIRI_AUTH_MODE = "demo";
  try { return await fn(); } finally {
    if (previous === undefined) delete process.env.SAFIRI_AUTH_MODE;
    else process.env.SAFIRI_AUTH_MODE = previous;
  }
}

/* ------------------------------------------------------------------ */
/* The organisation                                                     */
/* ------------------------------------------------------------------ */

const DEPARTMENTS = [
  { key: "ops", name: "Operations", code: "OPS-JHB", budget: 1_800_000 },
  { key: "sales", name: "Sales", code: "SAL-CPT", budget: 2_400_000 },
  { key: "eng", name: "Engineering", code: "ENG-PLAT", budget: 1_200_000 },
  { key: "fin", name: "Finance", code: "FIN-HQ", budget: 600_000 },
] as const;

/** Cost centre names (codes as above; EXEC-HQ comes from createOrg). */
const CENTRE_NAMES: Record<string, string> = {
  "EXEC-HQ": "Executive office", "OPS-JHB": "Operations, Johannesburg", "SAL-CPT": "Sales, Cape Town",
  "ENG-PLAT": "Engineering platform", "FIN-HQ": "Finance, head office",
};

/** Rand per unit, roughly; the sample varies them a little week by week. */
const SAMPLE_RATES: Record<string, number> = { KES: 0.1405, NGN: 0.0118, GBP: 23.42, USD: 18.06 };

/** The local-currency receipt on a claim for a trip abroad. */
const FOREIGN_RECEIPT: Record<string, { vendor: string; amount: number; currency: string; description: string }> = {
  Nairobi: { vendor: "Uber · JKIA → Westlands", amount: 2600, currency: "KES", description: "Airport transfer in Nairobi." },
  Lagos: { vendor: "Hotel shuttle · Murtala Muhammed", amount: 38000, currency: "NGN", description: "Airport shuttle in Lagos." },
  London: { vendor: "Heathrow Express", amount: 25, currency: "GBP", description: "Airport train in London." },
};

interface PersonSpec { key: string; first: string; last: string; role: User["role"]; tier: User["tier"]; dept: string; manager?: string; baseCity?: string }

/** The organisation's default base city; Sales works from Cape Town (and one person from Durban). */
const SAMPLE_DEFAULT_BASE_CITY = "JNB";
const SALES_BASE_CITY = "CPT";

const PEOPLE: PersonSpec[] = [
  { key: "ceo", first: "Nomsa", last: "Dlamini", role: "executive", tier: 5, dept: "Executive" },
  { key: "cfo", first: "Lerato", last: "Mokoena", role: "finance", tier: 4, dept: "Finance", manager: "ceo" },
  { key: "fin1", first: "Pieter", last: "van Wyk", role: "finance", tier: 2, dept: "Finance", manager: "cfo" },
  { key: "ops-head", first: "Sibusiso", last: "Ndlovu", role: "director", tier: 4, dept: "Operations", manager: "ceo" },
  { key: "ops-mgr", first: "Ayesha", last: "Patel", role: "manager", tier: 3, dept: "Operations", manager: "ops-head" },
  { key: "ops1", first: "Thabo", last: "Molefe", role: "employee", tier: 2, dept: "Operations", manager: "ops-mgr" },
  { key: "ops2", first: "Zanele", last: "Khumalo", role: "employee", tier: 1, dept: "Operations", manager: "ops-mgr" },
  { key: "ops3", first: "Johan", last: "Botha", role: "employee", tier: 1, dept: "Operations", manager: "ops-mgr" },
  { key: "sales-head", first: "Kagiso", last: "Mahlangu", role: "director", tier: 4, dept: "Sales", manager: "ceo" },
  { key: "sales-mgr", first: "Fatima", last: "Adams", role: "manager", tier: 3, dept: "Sales", manager: "sales-head" },
  { key: "sales1", first: "Lindiwe", last: "Zulu", role: "employee", tier: 2, dept: "Sales", manager: "sales-mgr" },
  { key: "sales2", first: "Riaan", last: "Pretorius", role: "employee", tier: 2, dept: "Sales", manager: "sales-mgr" },
  { key: "sales3", first: "Naledi", last: "Sithole", role: "employee", tier: 1, dept: "Sales", manager: "sales-mgr", baseCity: "DUR" },
  { key: "eng-head", first: "Ahmed", last: "Hassan", role: "director", tier: 4, dept: "Engineering", manager: "ceo" },
  { key: "eng-mgr", first: "Megan", last: "Fourie", role: "manager", tier: 3, dept: "Engineering", manager: "eng-head" },
  { key: "eng1", first: "Sipho", last: "Nkosi", role: "employee", tier: 2, dept: "Engineering", manager: "eng-mgr" },
  { key: "eng2", first: "Chloe", last: "Naidoo", role: "employee", tier: 1, dept: "Engineering", manager: "eng-mgr" },
];

const DEPT_OF_PERSON: Record<string, string> = { Executive: "fin", Finance: "fin", Operations: "ops", Sales: "sales", Engineering: "eng" };

/* ------------------------------------------------------------------ */
/* Trip templates (fixture-style carts; prices vary by seed)            */
/* ------------------------------------------------------------------ */

interface Template {
  name: string;
  destination: string;
  origin: string;
  nights: number;
  legs: (r: ReturnType<typeof rng>, pax: number) => Array<Record<string, unknown>>;
  purpose: string;
  justification?: string;
}

const TEMPLATES: Record<string, Template> = {
  durbanDay: {
    name: "Durban day trip", origin: "Johannesburg", destination: "Durban", nights: 0, purpose: "Customer meeting",
    legs: (r) => [
      { kind: "flight", vendor: "FlySafair", amountZar: r.vary(920, 0.15), metadata: { from: "JNB", to: "DUR", bee: 1 } },
      { kind: "flight", vendor: "FlySafair", amountZar: r.vary(920, 0.15), metadata: { from: "DUR", to: "JNB", bee: 1 } },
    ],
  },
  capeTown: {
    name: "Cape Town visit", origin: "Johannesburg", destination: "Cape Town", nights: 2, purpose: "Client workshop",
    legs: (r, pax) => [
      { kind: "flight", vendor: r.pick(["FlySafair", "Airlink"]), amountZar: r.vary(2480 * pax, 0.12), metadata: { pax, bee: 1 } },
      { kind: "hotel", vendor: r.pick(["Radisson Red V&A", "Protea Hotel Waterfront", "Southern Sun Cullinan"]), amountZar: r.vary(1650 * 2 * Math.ceil(pax / 2), 0.12), metadata: { nights: 2, rooms: Math.ceil(pax / 2), bee: 2 } },
      { kind: "ground", vendor: "Bolt Corporate", amountZar: r.vary(340 * pax, 0.2), metadata: { transfers: 2, bee: 1 } },
    ],
  },
  pe: {
    name: "Gqeberha site visit", origin: "Johannesburg", destination: "Port Elizabeth", nights: 1, purpose: "Warehouse audit",
    legs: (r) => [
      { kind: "flight", vendor: "Airlink", amountZar: r.vary(3150, 0.12), metadata: { bee: 2 } },
      { kind: "hotel", vendor: "The Boardwalk", amountZar: r.vary(1980, 0.1), metadata: { nights: 1, bee: 4 } },
      // No supplier rating on file for this car-hire firm.
      { kind: "ground", vendor: "Coastal Car Hire", amountZar: r.vary(890, 0.2), metadata: {} },
    ],
  },
  nairobi: {
    name: "Nairobi partner meeting", origin: "Johannesburg", destination: "Nairobi", nights: 3, purpose: "Distribution partner review",
    justification: "Partner contract renewal needs the regional lead on site; earlier flights were sold out.",
    legs: (r) => [
      { kind: "flight", vendor: "Kenya Airways", amountZar: r.vary(14800, 0.1), metadata: { bee: 3 } },
      { kind: "hotel", vendor: "Radisson Blu Upper Hill", amountZar: r.vary(9600, 0.1), metadata: { nights: 3, bee: 3 } },
      { kind: "visa", vendor: "Kenya eTA", amountZar: 620, metadata: { bee: 2 } },
    ],
  },
  lagosBiz: {
    name: "Lagos conference (business class)", origin: "Johannesburg", destination: "Lagos", nights: 2, purpose: "AfCFTA trade conference",
    justification: "Speaking at the AfCFTA conference; the overnight sectors need business class to present on arrival.",
    legs: (r) => [
      { kind: "flight", vendor: "SAA", amountZar: r.vary(29880, 0.06), metadata: { class: "biz", bee: 1 } },
      { kind: "hotel", vendor: "Lagos Continental", amountZar: r.vary(8420, 0.08), metadata: { nights: 2, bee: 3 } },
      { kind: "visa", vendor: "Nigeria Visa Office", amountZar: 1200, metadata: { bee: 2 } },
      { kind: "ground", vendor: "Bolt Corporate", amountZar: r.vary(1740, 0.1), metadata: { transfers: 3, bee: 1 } },
    ],
  },
  london: {
    name: "London executive meetings", origin: "Johannesburg", destination: "London", nights: 3, purpose: "Investor meetings",
    justification: "Investor meetings in London; 11-hour overnight sectors and the meeting venue hotel.",
    legs: (r) => [
      { kind: "flight", vendor: "British Airways", amountZar: r.vary(78400, 0.05), metadata: { class: "biz", bee: 2 } },
      { kind: "hotel", vendor: "The Savoy", amountZar: r.vary(37200, 0.06), metadata: { nights: 3, bee: 1 } },
      { kind: "ground", vendor: "Heathrow Express", amountZar: 1800, metadata: { transfers: 2, bee: 1 } },
    ],
  },
};

type Route = "self" | "single" | "dual";
type Ending = "booked" | "declined" | "cancelled" | "pending";

interface PlannedTrip {
  month: string; day: number; owner: string; template: string; pax: number; route: Route; ending: Ending; expense?: "full" | "light";
  /** Today phase only: exact submission day and first travel day (YYYY-MM-DD). */
  submitted?: string; startDate?: string;
}

/** A weekday on or before `date` (the today phase never submits in the future). */
const weekdayBack = (date: string) => {
  const dow = new RealDate(`${date}T00:00:00Z`).getUTCDay();
  return dow === 6 ? addDays(date, -1) : dow === 0 ? addDays(date, -2) : date;
};

/** The today phase: trips around `today` (YYYY-MM-DD, South African date). */
function planToday(today: string): PlannedTrip[] {
  const month = today.slice(0, 7);
  const trip = (owner: string, template: string, route: Route, ending: Ending, submittedDaysAgo: number, departsInDays: number, pax = 1): PlannedTrip =>
    ({ month, day: 1, owner, template, pax, route, ending, submitted: weekdayBack(addDays(today, -submittedDaysAgo)), startDate: addDays(today, departsInDays) });
  return [
    trip("eng2", "capeTown", "single", "booked", 12, -1),          // travelling now
    trip("ops1", "capeTown", "single", "booked", 9, 2),
    trip("sales1", "nairobi", "single", "booked", 10, 5),
    trip("eng1", "pe", "single", "booked", 8, 8),
    trip("sales-mgr", "capeTown", "single", "booked", 7, 12, 3),
    trip("ops-mgr", "durbanDay", "self", "booked", 6, 24),
    trip("sales2", "capeTown", "single", "booked", 5, 33),
    // Waiting for a decision, travelling later.
    trip("sales3", "capeTown", "single", "pending", 2, 10),
    trip("eng-head", "lagosBiz", "dual", "pending", 1, 18),
    trip("ops2", "nairobi", "single", "pending", 1, 40),
  ];
}

/** About eight trips a month over six months, plus a few still awaiting approval. */
function planTrips(r: ReturnType<typeof rng>, endMonth: string): PlannedTrip[] {
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(endMonth, i - 5));
  const travellers = ["ops1", "ops2", "ops3", "ops-mgr", "sales1", "sales2", "sales3", "sales-mgr", "eng1", "eng2", "eng-mgr"];
  const plan: PlannedTrip[] = [];
  months.forEach((month, m) => {
    const count = r.int(7, 9);
    for (let i = 0; i < count; i += 1) {
      const day = 2 + Math.floor((i * 26) / count) + r.int(0, 1);
      const roll = r.next();
      let template = "capeTown"; let route: Route = "single"; let pax = 1;
      let owner = r.pick(travellers);
      if (roll < 0.25) { template = "durbanDay"; route = "self"; }
      else if (roll < 0.45) { template = "capeTown"; }
      else if (roll < 0.58) { template = "capeTown"; pax = r.int(3, 5); owner = r.pick(["ops-mgr", "sales-mgr", "eng-mgr"]); }
      else if (roll < 0.72) { template = "pe"; }
      else if (roll < 0.85) { template = "nairobi"; owner = r.pick(["sales1", "sales2", "sales-mgr", "ops-mgr"]); }
      else if (roll < 0.95) { template = "lagosBiz"; route = "dual"; owner = r.pick(["sales-head", "ops-head", "eng-head"]); }
      else { template = "london"; route = "dual"; owner = "cfo"; }
      let ending: Ending = "booked";
      const end = r.next();
      if (route !== "self" && end < 0.08) ending = "declined";
      else if (route === "self" && end < 0.15) ending = "cancelled";
      const expense = ending === "booked" && m % 2 === 0 && i < 3 ? (i === 0 ? "full" : "light") : undefined;
      plan.push({ month, day: Math.min(day, 27), owner, template, pax, route, ending, expense });
    }
  });
  // Still waiting for a decision in the month after the history.
  const current = shiftMonth(endMonth, 1);
  plan.push({ month: current, day: 2, owner: "sales2", template: "capeTown", pax: 1, route: "single", ending: "pending" });
  plan.push({ month: current, day: 3, owner: "eng-head", template: "lagosBiz", pax: 1, route: "dual", ending: "pending" });
  plan.push({ month: current, day: 3, owner: "ops1", template: "nairobi", pax: 1, route: "single", ending: "pending" });
  return plan;
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

const dayOf = (month: string, day: number) => `${month}-${String(day).padStart(2, "0")}`;
const weekday = (date: string) => {
  const dow = new RealDate(`${date}T00:00:00Z`).getUTCDay();
  return dow === 6 ? addDays(date, 2) : dow === 0 ? addDays(date, 1) : date;
};
const saMonthOf = (iso: string) => new RealDate(RealDate.parse(iso) + 2 * 3600_000).toISOString().slice(0, 7);
const daysBetween = (from: string, to: string) => Math.round((RealDate.parse(`${to}T00:00:00Z`) - RealDate.parse(`${from}T00:00:00Z`)) / 86_400_000);
const addDays = (date: string, days: number) => new RealDate(RealDate.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Main                                                                 */
/* ------------------------------------------------------------------ */

export interface SeedSampleResult {
  orgId: string;
  adminEmail: string;
  trips: { total: number; booked: number; declined: number; cancelled: number; pending: number; byRoute: Record<Route, number> };
  expenseClaims: number;
  receipts: number;
  allowanceLines: number;
  changes: { requested: number; completed: number; declined: number; pending: number; cancellations: number };
  overdueReminders: number;
  /** Trips the travel desk worked on: one issued in full, one waiting on a price decision. */
  desk: { issued: number; waiting: number; tripIds: string[] };
  /** Relative mode: the day taken as today and the trips dated from it; null under the demo calendar. */
  today: { date: string; trips: number; upcoming: number; travellingNow: number } | null;
  feedback: number;
  months: string[];
}

/** Approval due time for the sample: 8 working hours, 08:00–17:00 SA time, one reminder. */
export const SAMPLE_SLA = { workingHours: 8, dayStartHour: 8, dayEndHour: 17, remind: true } as const;

/** Call after bootStore(). */
export async function seedSample(options: SeedSampleOptions): Promise<SeedSampleResult> {
  const log = options.log ?? (() => {});
  if (db.state.organizations.some((org) => org.id === SAMPLE_ORG_ID)) {
    throw new UsageError(`${SAMPLE_ORG_ID} already exists in this store; sample data was seeded before.`);
  }
  if (db.state.trips.length > 0 && !options.force) {
    throw new UsageError(`This store already has ${db.state.trips.length} trip(s). Seed sample data into a store of its own, or re-run with --force to add it anyway.`);
  }
  const previousAiMode = process.env.SAFIRI_AI_MODE;
  const previousDemoDate = process.env.SAFIRI_DEMO_DATE;
  process.env.SAFIRI_AI_MODE = "demo"; // no model calls, scripted stage output
  const r = rng(options.seed);
  const relative = options.relativeToday ?? businessCalendar() === "real";
  const realNow = options.now ?? RealDate.now();
  const today = new RealDate(realNow + 2 * 3600_000).toISOString().slice(0, 10);
  const routes = await loadRoutes();
  const firstMonth = shiftMonth(options.endMonth, -5);
  installVirtualClock();
  clockCeiling = relative ? realNow - 60_000 : null;
  // Business times (decisions, settlement, submission) follow the virtual clock too.
  setBusinessClock(() => Date.now());
  try {
    /* Organisation, cost centres, administrator */
    at(addDays(dayOf(firstMonth, 1), -14), "08:00");
    await createOrg({
      id: SAMPLE_ORG_ID, name: "Kopano Logistics (SAMPLE DATA)", country: "ZA",
      legalEntity: "Kopano Logistics (Pty) Ltd (SAMPLE)", taxNumber: "4999999999", vatRegistered: true,
      costCentreCode: "EXEC-HQ", budgetZar: "900000",
    });
    const centres: Record<string, CostCentre> = {};
    await db.tx(() => {
      const org = db.state.organizations.find((o) => o.id === SAMPLE_ORG_ID)!;
      (org as unknown as Record<string, unknown>).sampleData = {
        sample: true, seed: options.seed, endMonth: options.endMonth, script: "scripts/seed-sample.ts",
        note: "Sample pilot data: simulated people, trips and receipts. Not a real organisation.",
      };
      const first = db.state.costCentres.find((c) => c.orgId === SAMPLE_ORG_ID)!;
      for (const dept of DEPARTMENTS) {
        const centre: CostCentre = {
          id: `CC-SAMPLE-${dept.code}`, orgId: SAMPLE_ORG_ID, legalEntityId: first.legalEntityId, code: dept.code,
          ownerId: "", budgetZarFy: dept.budget, spentZarFy: 0, fiscalYear: first.fiscalYear,
        };
        db.state.costCentres.push(centre);
        centres[dept.key] = centre;
      }
      centres.exec = first;
      appendAudit({
        orgId: SAMPLE_ORG_ID, actorId: "SYSTEM", actorKind: "system", action: "sample:seed:organisation",
        subjectKind: "policy", subjectId: SAMPLE_ORG_ID,
        payload: { seed: options.seed, endMonth: options.endMonth, costCentres: DEPARTMENTS.map((d) => d.code) },
      });
    });
    const adminEmail = `admin@${SAMPLE_EMAIL_DOMAIN}`;
    const admin = (await createAdmin({ email: adminEmail, orgId: SAMPLE_ORG_ID, firstName: "Thandi", lastName: "Admin (Sample)", department: "IT", costCentreId: centres.exec.id })).user;

    /* People and approval routing, through the admin routes */
    const ids: Record<string, string> = {};
    await asSignedIn(routes, admin.id, async (cookie) => {
      for (const p of PEOPLE) {
        const centre = p.dept === "Executive" ? centres.exec : centres[DEPT_OF_PERSON[p.dept]];
        const body = expectOk(await call(routes.users.POST, {
          cookie, path: "/api/admin/users",
          body: {
            email: `${p.first}.${p.last}`.toLowerCase().replace(/[^a-z.]/g, "") + `@${SAMPLE_EMAIL_DOMAIN}`,
            firstName: p.first, lastName: p.last, role: p.role, tier: p.tier, department: p.dept, costCentreId: centre.id,
            ...(p.manager ? { managerId: ids[p.manager] } : {}),
            // Every person has a base city, so a typed request needs no departure question.
            baseCity: p.baseCity ?? (p.dept === "Sales" ? SALES_BASE_CITY : SAMPLE_DEFAULT_BASE_CITY),
          },
        }), `create ${p.key}`);
        ids[p.key] = body.user.id;
      }
      expectOk(await call(routes.organisation.PATCH, {
        cookie, method: "PATCH", path: "/api/admin/organisation",
        body: { defaultBaseCity: SAMPLE_DEFAULT_BASE_CITY },
      }), "default base city");
      expectOk(await call(routes.policy.PATCH, {
        cookie, method: "PATCH", path: "/api/admin/approval-policy",
        body: {
          noManagerApproverId: ids.cfo,
          departmentHeadId: ids["ops-head"],
          departmentHeads: { Operations: ids["ops-head"], Sales: ids["sales-head"], Engineering: ids["eng-head"], Finance: ids.cfo, Executive: ids.ceo },
          financeApproverId: ids.cfo,
          selfServiceCapZar: 2500,
          dualApproval: { minTotalZar: 45000, minTravellers: null },
        },
      }), "approval policy");
      expectOk(await call(routes.hotelCaps.PUT, {
        cookie, method: "PUT", path: "/api/admin/hotel-caps",
        body: { defaultNightlyCapZar: 2400, seasons: [], cities: [] },
      }), "hotel caps");
      expectOk(await call(routes.approvalSla.PATCH, { cookie, method: "PATCH", path: "/api/admin/approval-sla", body: SAMPLE_SLA }), "approval due time");
      const effectiveFrom = process.env.SAFIRI_DEMO_DATE!;
      expectOk(await call(routes.allowanceRates.PATCH, {
        cookie, method: "PATCH", path: "/api/admin/allowances",
        body: {
          perDiem: {
            domestic: [{ effectiveFrom, amountZarPerDay: 450, note: "Sample rate" }],
            international: [{ effectiveFrom, amountZarPerDay: 1200, note: "Sample rate" }],
          },
          mileage: [{ effectiveFrom, ratePerKmZar: 4.84, note: "Sample rate" }],
        },
      }), "allowance rates");
      // Names for the cost centres, as the administrator would type them.
      const listed = expectOk(await call(routes.costCentres.GET, { cookie, method: "GET", path: "/api/admin/cost-centres" }), "cost centres").costCentres as Json[];
      for (const row of listed) {
        const name = CENTRE_NAMES[row.code as string];
        if (!name) continue;
        expectOk(await call(routes.costCentre.PATCH, { cookie, method: "PATCH", id: row.id, path: `/api/admin/cost-centres/${row.id}`, body: { updatedAt: row.updatedAt, name } }), `name ${row.code}`);
      }
      // Reference rates, entered weekly from two weeks before the first month to the end of the next month.
      const set: Array<{ currency: string; date: string; zarPerUnit: number; note: string }> = [];
      const mondays: string[] = [];
      for (let day = weekday(addDays(dayOf(firstMonth, 1), -14)); day <= dayOf(shiftMonth(options.endMonth, 1), 28); day = addDays(day, 7)) mondays.push(day);
      mondays.forEach((date, week) => {
        for (const [currency, base] of Object.entries(SAMPLE_RATES)) {
          set.push({ currency, date, zarPerUnit: Math.round(base * (1 + 0.012 * Math.sin(week + currency.length)) * 10_000) / 10_000, note: "Sample rate" });
        }
      });
      const rates = expectOk(await call(routes.fxRates.GET, { cookie, method: "GET", path: "/api/admin/fx-rates" }), "rates");
      expectOk(await call(routes.fxRates.PATCH, { cookie, method: "PATCH", path: "/api/admin/fx-rates", body: { updatedAt: rates.updatedAt, set } }), "reference rates");
    });
    await db.tx(() => {
      for (const dept of DEPARTMENTS) {
        const head = { ops: "ops-head", sales: "sales-head", eng: "eng-head", fin: "cfo" }[dept.key]!;
        centres[dept.key].ownerId = ids[head];
      }
    });
    log(`Organisation ${SAMPLE_ORG_ID} with ${PEOPLE.length + 1} people and ${DEPARTMENTS.length + 1} cost centres.`);

    /* Trips */
    const plan = planTrips(r, options.endMonth);
    const counts = { total: 0, booked: 0, declined: 0, cancelled: 0, pending: 0, byRoute: { self: 0, single: 0, dual: 0 } as Record<Route, number> };
    const forExpenses: Array<{ trip: Trip; kind: "full" | "light" }> = [];
    const overdueMonth = shiftMonth(options.endMonth, -2);
    let overdueReminders = 0;
    let overdueDone = false;
    const runTrip = async (item: PlannedTrip, r: ReturnType<typeof rng>) => {
      const template = TEMPLATES[item.template];
      const ownerId = ids[item.owner];
      const owner = db.state.users.find((u) => u.id === ownerId)!;
      const submitted = item.submitted ?? weekday(dayOf(item.month, item.day));
      const drawn = addDays(submitted, r.int(7, 16));
      const startDate = item.startDate ?? drawn;
      const endDate = addDays(startDate, template.nights);
      const travellerIds = [ownerId];
      if (item.pax > 1) {
        const peers = PEOPLE.filter((p) => p.dept === owner.department && ids[p.key] !== ownerId && p.role !== "director").map((p) => ids[p.key]);
        travellerIds.push(...peers.slice(0, item.pax - 1));
      }
      const pax = travellerIds.length;
      at(submitted, `0${r.int(8, 9)}:${String(r.int(0, 59)).padStart(2, "0")}`);
      const started = await asDemo(() => call(routes.start.POST, {
        path: "/api/trips/start",
        body: {
          prompt: `${template.name} for ${template.purpose.toLowerCase()} (sample).`,
          actorId: ownerId,
          pipeline: "booking",
          ...(template.justification ? { justification: template.justification } : {}),
          tripSeed: {
            origin: template.origin, destination: template.destination, startDate, endDate, travellerIds,
            costCentreId: owner.costCentreId, approvalWorkflow: { kind: item.route },
            brief: { purpose: `${template.purpose} (sample)` },
            bookings: template.legs(r, pax),
          },
        },
      }));
      let trip = expectOk(started, `start ${item.template}`).trip as Trip;
      counts.total += 1;
      counts.byRoute[trip.approvalWorkflow?.kind as Route ?? "single"] += 1;
      if (trip.stage === "plan") {
        // Held for a reason (cart outside policy without one): give it, as the traveller would.
        trip = expectOk(await asDemo(() => call(routes.advance.POST, {
          id: trip.id, path: `/api/trips/${trip.id}/advance`,
          body: { opKey: "confirm-plan", actorId: ownerId, expectedStage: "plan", justification: template.justification ?? "Client deadline; no cheaper option met the meeting times." },
        })), "submit").trip;
      }

      if (item.ending === "pending") { counts.pending += 1; return; }
      // Each decision comes 45 minutes to 5 hours after the previous step, in office hours.
      let cursor = virtualMs!;
      for (let guard = 0; guard < 6 && trip.stage && !["done", "cancelled"].includes(trip.stage); guard += 1) {
        const gate = trip.approvalWorkflow?.steps?.find((s) => s.key === trip.stage);
        let opKey: string;
        let actorId = gate?.actorId ?? ownerId;
        if (trip.stage === "self-confirm") opKey = item.ending === "cancelled" ? "cancel-booking" : "confirm-booking";
        else if (trip.stage === "approve") opKey = item.ending === "declined" && trip.approvalWorkflow?.kind !== "dual" ? "decline" : "approve";
        else if (trip.stage === "finance-approve") opKey = item.ending === "declined" ? "finance-decline" : "finance-approve";
        else if (trip.stage === "distribute") { opKey = "finish"; actorId = ownerId; }
        else break;
        cursor = officeHoursAfter(cursor, r.int(45, 300));
        if (!overdueDone && trip.stage === "approve" && item.month === overdueMonth && item.ending === "booked" && item.route === "single") {
          // One approval left waiting two days: past its due time, the reminder pass sends the
          // approver an overdue e-mail (as the notification worker's timer would), then they decide.
          overdueDone = true;
          atMs(morningAfter(cursor, 2));
          overdueReminders += (await db.tx(() => sendOverdueReminders(SAMPLE_ORG_ID, new Date()))).length;
          cursor = virtualMs! + 30 * 60_000;
        }
        atMs(cursor);
        trip = expectOk(await asDemo(() => call(routes.advance.POST, {
          id: trip.id, path: `/api/trips/${trip.id}/advance`,
          body: { opKey, actorId, expectedStage: trip.stage, ...(opKey.includes("decline") ? { note: "Not this quarter: please combine with the next regional visit." } : {}) },
        })), `${opKey} ${trip.id}`).trip;
      }
      if (trip.status === "booked" || trip.stage === "done") counts.booked += 1;
      else if (item.ending === "declined") counts.declined += 1;
      else if (item.ending === "cancelled") counts.cancelled += 1;
      if (item.expense && trip.stage === "done" && trip.paymentRecord) forExpenses.push({ trip, kind: item.expense });
    };
    // Relative mode: the trips awaiting approval move to the today phase.
    for (const item of plan) if (!(relative && item.ending === "pending")) await runTrip(item, r);
    log(`${counts.total} trips: ${counts.booked} booked, ${counts.declined} declined, ${counts.cancelled} cancelled, ${counts.pending} awaiting approval.`);

    /* Expense claims with manual receipts, signed in as the owner and as finance */
    let receiptCount = 0;
    let allowanceLines = 0;
    let claimIndex = 0;
    let submittedClaims = 0;
    for (const { trip, kind } of forExpenses) {
      const claimDay = addDays(trip.endDate.slice(0, 10), 2);
      at(claimDay, "08:30");
      const claim = await asSignedIn(routes, trip.ownerId, async (cookie) => expectOk(await call(routes.start.POST, {
        cookie, path: "/api/trips/start",
        body: { prompt: `Reconcile expenses from ${trip.destination} (${trip.id}) (sample).`, pipeline: "expense", tripSeed: { sourceTripId: trip.id, startDate: trip.startDate, endDate: trip.endDate } },
      }), "start claim").trip as Trip);
      const tripDay = trip.startDate.slice(0, 10);
      const dinner = r.vary(1450, 0.2);
      const lines: Array<{ body: Record<string, unknown>; file?: boolean }> = [
        { body: { vendor: "Bolt · airport → hotel", date: tripDay, amount: r.vary(280, 0.2), currency: "ZAR", category: "ground", vatZar: 0, description: "Airport transfer." }, file: true },
        { body: { vendor: "Ocean Basket · client dinner", date: tripDay, amount: dinner, currency: "ZAR", category: "meals", vatZar: Math.round((dinner * 15 / 115) * 100) / 100, invoice: { kind: "abridged", supplierVatNumber: "4100000017", invoiceNumber: `OB-${r.int(1000, 9999)}` }, description: "Dinner with the client team." }, file: true },
        // No document: flagged when above the receipt threshold.
        { body: { vendor: "Hotel parking", date: addDays(tripDay, 1), amount: r.vary(650, 0.1), currency: "ZAR", category: "other", description: "Parking for the hire car." } },
      ];
      // Abroad: one receipt in the local currency, without a rand amount, so the reference rate converts it.
      const abroad = FOREIGN_RECEIPT[trip.destination ?? ""];
      if (abroad) lines.push({ body: { vendor: abroad.vendor, date: tripDay, amount: abroad.amount, currency: abroad.currency, category: "ground", vatZar: 0, description: abroad.description }, file: true });
      if (kind === "full") {
        lines.push({ body: { vendor: "Hotel minibar", date: addDays(tripDay, 1), amount: r.vary(320, 0.2), currency: "ZAR", category: "meals", description: "Minibar and personal snacks." }, file: true });
      }
      const receiptIds: string[] = [];
      await asSignedIn(routes, trip.ownerId, async (cookie) => {
        for (const line of lines) {
          const body = { tripId: claim.id, ...line.body };
          let result;
          if (line.file) {
            const form = new FormData();
            form.set("data", JSON.stringify(body));
            const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...(line.body.currency === "ZAR" ? r.bytes(512) : Array.from({ length: 512 }, (_, i) => (i * 37 + receiptCount) % 256))]);
            form.set("file", new File([png], `sample-receipt-${receiptCount + 1}.png`, { type: "image/png" }));
            result = await call(routes.receipts.POST, { cookie, path: "/api/expenses/receipts", form });
          } else {
            result = await call(routes.receipts.POST, { cookie, path: "/api/expenses/receipts", body });
          }
          receiptIds.push(expectOk(result, `receipt ${line.body.vendor}`).receipt.id);
          receiptCount += 1;
        }
        // Allowance lines (no receipt, no VAT) at the organisation's rates.
        if (claimIndex % 2 === 0) {
          // Dates default to every day of the claim's trip (given the source trip's dates when it started).
          receiptIds.push(expectOk(await call(routes.allowances.POST, { cookie, path: "/api/expenses/allowances", body: { tripId: claim.id, kind: "per-diem", region: ["Durban", "Cape Town", "Port Elizabeth"].includes(trip.destination ?? "") ? "domestic" : "international", description: "Per diem for the trip days (sample)." } }), "per diem").receipt.id);
          allowanceLines += 1;
        }
        if (claimIndex % 3 === 0) {
          receiptIds.push(expectOk(await call(routes.allowances.POST, {
            cookie, path: "/api/expenses/allowances",
            body: { tripId: claim.id, kind: "mileage", date: tripDay, distanceKm: 38 + claimIndex * 7, route: "Home – OR Tambo and back (sample)", vehicle: "Own car" },
          }), "mileage").receipt.id);
          allowanceLines += 1;
        }
        // D4: the last claim stays a draft the employee is still filling in; finance never sees it.
        if (claimIndex === forExpenses.length - 1) return;
        expectOk(await call(routes.advance.POST, {
          cookie, id: claim.id, path: `/api/trips/${claim.id}/advance`,
          body: { opKey: "review-flags", expectedStage: "match" },
        }), "submit claim");
        submittedClaims += 1;
      });
      if (claimIndex === forExpenses.length - 1) { claimIndex += 1; continue; }
      // Finance works the queue: some items decided, some sent back, some left pending.
      at(addDays(claimDay, 1), "11:00");
      const flagged = receiptIds.filter((id) => db.state.receipts.find((rc) => rc.id === id)?.review?.state === "pending");
      await asSignedIn(routes, ids.fin1, async (cookie) => {
        for (const [i, receiptId] of flagged.entries()) {
          const variant = (claimIndex + i) % 3;
          if (variant === 0) continue; // stays pending
          const body = variant === 1
            ? { receiptId, action: "request-info", message: "Please upload the parking slip or the hotel folio line." }
            : { receiptId, action: kind === "full" && i === flagged.length - 1 ? "reject" : "approve", note: "Checked against the trip dates (sample)." };
          expectOk(await call(routes.review.POST, { cookie, path: "/api/expenses/review", body }), "review");
        }
      });
      claimIndex += 1;
    }
    log(`${forExpenses.length} expense claims (${submittedClaims} submitted, ${forExpenses.length - submittedClaims} still a draft) with ${receiptCount} manual receipts and ${allowanceLines} allowance lines.`);

    /* Changes and cancellations, requested by the owner and decided by the approvers */
    const changes = await seedChanges(routes, options.endMonth, new Set(forExpenses.map((f) => f.trip.id)));
    log(`${changes.requested} change or cancellation requests: ${changes.completed} carried out (${changes.cancellations} cancellation), ${changes.declined} declined, ${changes.pending} pending; ${overdueReminders} overdue approval reminder(s).`);

    let today_ = { trips: 0, upcoming: 0, travellingNow: 0 };
    if (relative) {
      const before = counts.total;
      const rToday = rng(options.seed + 1_000_003);
      for (const item of planToday(today)) await runTrip(item, rToday);
      const mine = db.state.trips.filter((t) => t.orgId === SAMPLE_ORG_ID && t.status === "booked");
      today_ = {
        trips: counts.total - before,
        upcoming: mine.filter((t) => t.startDate.slice(0, 10) > today).length,
        travellingNow: mine.filter((t) => t.startDate.slice(0, 10) <= today && t.endDate.slice(0, 10) >= today).length,
      };
      log(`Today (${today}): ${today_.trips} trips dated from today: ${today_.travellingNow} under way, ${today_.upcoming} booked and still to depart.`);
    }

    const desk = await seedTravelDesk(routes, admin.id, ids.fin1, options.endMonth, relative ? today : null);
    log(`Travel desk: ${desk.issued ? `${desk.issued} fully issued` : "none issued"}, ${desk.waiting ? `${desk.waiting} waiting on a price decision` : "none waiting"}.`);
    const feedback = await seedFeedback(routes, admin.id, ids, options.endMonth, relative ? today : null);
    log(`${feedback} feedback notes (1 handled).`);

    return {
      orgId: SAMPLE_ORG_ID, adminEmail, trips: counts, expenseClaims: forExpenses.length, receipts: receiptCount,
      allowanceLines, changes, overdueReminders, desk, feedback, today: relative ? { date: today, ...today_ } : null,
      months: Array.from({ length: 6 }, (_, i) => shiftMonth(options.endMonth, i - 5)),
    };
  } finally {
    uninstallVirtualClock();
    clockCeiling = null;
    setBusinessClock();
    if (previousAiMode === undefined) delete process.env.SAFIRI_AI_MODE; else process.env.SAFIRI_AI_MODE = previousAiMode;
    if (previousDemoDate === undefined) delete process.env.SAFIRI_DEMO_DATE; else process.env.SAFIRI_DEMO_DATE = previousDemoDate;
  }
}

/**
 * Change and cancellation requests on booked trips that have no expense
 * claim, single approval only, picked by settlement order (no random draws,
 * so the trip figures above do not move):
 *   one night longer (additional charge), one night shorter (refund),
 *   a change that is declined, a cancellation (full refund), and a change
 *   still pending in the last month.
 */
async function seedChanges(routes: Routes, endMonth: string, withClaims: Set<string>) {
  const out = { requested: 0, completed: 0, declined: 0, pending: 0, cancellations: 0 };
  const candidates = db.state.trips
    .filter((t) => t.orgId === SAMPLE_ORG_ID && t.status === "booked" && t.stage === "done" && t.paymentRecord && !withClaims.has(t.id) && t.approvalWorkflow?.kind !== "dual")
    .sort((a, b) => RealDate.parse(a.paymentRecord!.settledAt) - RealDate.parse(b.paymentRecord!.settledAt));
  const settledMonth = (t: Trip) => new RealDate(RealDate.parse(t.paymentRecord!.settledAt) + 2 * 3600_000).toISOString().slice(0, 7);
  const used = new Set<string>();
  const pick = (month: string, test: (t: Trip) => boolean = () => true) => {
    const found = candidates.find((t) => !used.has(t.id) && settledMonth(t) === month && test(t))
      ?? candidates.find((t) => !used.has(t.id) && settledMonth(t) <= month && test(t));
    if (found) used.add(found.id);
    return found;
  };
  const nights = (t: Trip) => daysBetween(t.startDate.slice(0, 10), t.endDate.slice(0, 10));
  const hasHotel = (t: Trip) => t.bookings.some((leg) => leg.kind === "hotel" && leg.status !== "cancelled");
  const firstWorkdayOf = (month: string) => morningAfter(RealDate.parse(`${month}-01T10:00:00.000+02:00`), 0);
  const plan: Array<{ trip: Trip | undefined; op: "request-change" | "request-cancellation"; args: (t: Trip) => Record<string, unknown>; decide: "approve" | "decline" | null; after: number; when?: (t: Trip) => number }> = [
    { trip: pick(shiftMonth(endMonth, -4), hasHotel), op: "request-change", decide: "approve", after: 3,
      args: (t) => ({ reason: "The client workshop runs a day longer (sample).", endDate: addDays(t.endDate.slice(0, 10), 1) }) },
    { trip: pick(shiftMonth(endMonth, -3), (t) => hasHotel(t) && nights(t) >= 2), op: "request-change", decide: "approve", after: 2,
      args: (t) => ({ reason: "Second workshop day cancelled by the client (sample).", endDate: addDays(t.endDate.slice(0, 10), -1) }) },
    { trip: pick(shiftMonth(endMonth, -2), hasHotel), op: "request-change", decide: "decline", after: 2,
      args: (t) => ({ reason: "Would like to stay over the weekend (sample).", endDate: addDays(t.endDate.slice(0, 10), 2) }) },
    // Paid late in one month, travelling in the next: cancelled on the next month's first working day,
    // so the refund settles in a later month than the charge.
    { trip: pick(shiftMonth(endMonth, -2), (t) => t.startDate.slice(0, 10) > new RealDate(firstWorkdayOf(shiftMonth(endMonth, -1)) + 2 * 3600_000).toISOString().slice(0, 10)) ?? pick(shiftMonth(endMonth, -1)),
      op: "request-cancellation", decide: "approve", after: 4,
      when: (t) => (saMonthOf(t.paymentRecord!.settledAt) === shiftMonth(endMonth, -2) ? firstWorkdayOf(shiftMonth(endMonth, -1)) : NaN),
      args: () => ({ reason: "The customer postponed the meeting indefinitely (sample)." }) },
    { trip: pick(endMonth, hasHotel), op: "request-change", decide: null, after: 1,
      args: (t) => ({ reason: "Customer asked to move the visit by a day (sample).", startDate: addDays(t.startDate.slice(0, 10), 1), endDate: addDays(t.endDate.slice(0, 10), 1) }) },
  ];
  for (const step of plan) {
    let trip = step.trip;
    if (!trip) continue;
    // Requested in office hours a few days after payment, before travel.
    const planned = step.when?.(trip);
    let cursor = planned !== undefined && Number.isFinite(planned) ? planned : officeHoursAfter(morningAfter(RealDate.parse(trip.paymentRecord!.settledAt), Math.min(step.after, Math.max(0, daysBetween(new RealDate(RealDate.parse(trip.paymentRecord!.settledAt) + 2 * 3600_000).toISOString().slice(0, 10), trip.startDate.slice(0, 10)) - 1))), 0);
    atMs(cursor);
    trip = expectOk(await asDemo(() => call(routes.advance.POST, {
      id: trip!.id, path: `/api/trips/${trip!.id}/advance`,
      body: { opKey: step.op, actorId: trip!.ownerId, expectedStage: trip!.stage, args: step.args(trip!) },
    })), `${step.op} ${trip.id}`).trip as Trip;
    out.requested += 1;
    if (!step.decide) { out.pending += 1; continue; }
    for (let guard = 0; guard < 4 && (trip.stage === "approve" || trip.stage === "finance-approve"); guard += 1) {
      const gate = trip.approvalWorkflow?.steps?.find((s) => s.key === trip!.stage);
      const decline = step.decide === "decline";
      const opKey = trip.stage === "approve" ? (decline ? "decline" : "approve") : (decline ? "finance-decline" : "finance-approve");
      cursor = officeHoursAfter(cursor, 90);
      atMs(cursor);
      trip = expectOk(await asDemo(() => call(routes.advance.POST, {
        id: trip!.id, path: `/api/trips/${trip!.id}/advance`,
        body: { opKey, actorId: gate?.actorId, expectedStage: trip!.stage, ...(decline ? { note: "Please keep the original dates (sample)." } : {}) },
      })), `${opKey} change ${trip.id}`).trip as Trip;
    }
    const request = trip.changeRequests?.at(-1);
    if (request?.status === "completed") { out.completed += 1; if (request.type === "cancellation") out.cancellations += 1; }
    else if (request?.status === "declined") out.declined += 1;
  }
  return out;
}

/**
 * The travel desk, signed in as the person given the permission: two booked
 * trips of the last month with no change request, one recorded and issued
 * in full (supplier references, an e-ticket for the flight), the other with
 * one price above the tolerance, waiting for the approver.
 */
async function seedTravelDesk(routes: Routes, adminId: string, deskId: string, endMonth: string, today: string | null) {
  const out = { issued: 0, waiting: 0, tripIds: [] as string[] };
  await asSignedIn(routes, adminId, async (cookie) => {
    expectOk(await call(routes.user.PATCH, { cookie, method: "PATCH", id: deskId, path: `/api/admin/users/${deskId}`, body: { travelDesk: true } }), "travel desk permission");
  });
  const trips = db.state.trips
    .filter((t) => t.orgId === SAMPLE_ORG_ID && t.status === "booked" && t.stage === "done" && t.paymentRecord && !(t.changeRequests ?? []).length
      && t.travellerIds.length === 1 && t.ownerId !== deskId
      // Relative mode: trips still to depart, soonest first; otherwise last month's.
      && (today ? t.startDate.slice(0, 10) > today : saMonthOf(t.paymentRecord.settledAt) === endMonth))
    .sort((a, b) => today ? a.startDate.localeCompare(b.startDate) : RealDate.parse(a.paymentRecord!.settledAt) - RealDate.parse(b.paymentRecord!.settledAt));
  const withFlight = trips.filter((t) => t.bookings.some((leg) => leg.kind === "flight" && leg.status !== "cancelled"));
  const [full, waiting] = today ? (withFlight.length >= 2 ? withFlight.slice(0, 2) : trips.slice(0, 2)) : withFlight.length >= 2 ? withFlight.slice(-2) : trips.slice(-2);
  for (const [index, trip] of [full, waiting].entries()) {
    if (!trip) continue;
    atMs(officeHoursAfter(morningAfter(RealDate.parse(trip.paymentRecord!.settledAt), 1), 60 * index));
    await asSignedIn(routes, deskId, async (cookie) => {
      const queue = expectOk(await call(routes.deskTrips.GET, { cookie, method: "GET", path: "/api/travel-desk/trips" }), "desk queue");
      const row = (queue.trips as Json[]).find((candidate) => candidate.tripId === trip.id);
      if (!row) throw new Error(`${trip.id} is not in the travel desk's queue`);
      for (const [n, item] of (row.items as Json[]).entries()) {
        const leg = trip.bookings.find((b) => b.vendor === item.vendor) ?? trip.bookings[n];
        const reference = `${item.kind === "flight" ? "PNR" : item.kind === "hotel" ? "HTL" : "GT"}-${trip.id.slice(-4)}${n}`;
        const overPrice = index === 1 && n === 0;
        const body = {
          supplier: item.vendor ?? leg?.vendor, supplierReference: reference, paidCurrency: "ZAR",
          paidAmount: overPrice ? Math.round(item.approvedZar * 1.12 + 600) : item.approvedZar,
          ...(overPrice ? { note: "The fare class booked had sold out; the next fare up (sample)." } : {}),
        };
        let recorded;
        if (item.kind === "flight" && !overPrice) {
          const form = new FormData();
          form.set("data", JSON.stringify(body));
          form.set("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, ...Array.from({ length: 256 }, (_, i) => (i * 11 + n) % 256)])], `e-ticket-${reference}.pdf`, { type: "application/pdf" }));
          recorded = await call(routes.deskItem.PATCH, { cookie, method: "PATCH", id: trip.id, key: item.legKey, path: `/api/travel-desk/trips/${trip.id}/items/${item.legKey}`, form });
        } else {
          recorded = await call(routes.deskItem.PATCH, { cookie, method: "PATCH", id: trip.id, key: item.legKey, path: `/api/travel-desk/trips/${trip.id}/items/${item.legKey}`, body });
        }
        expectOk(recorded, `desk record ${trip.id} ${item.legKey}`);
        if (index === 0) expectOk(await call(routes.deskIssue.POST, { cookie, id: trip.id, key: item.legKey, path: `/api/travel-desk/trips/${trip.id}/items/${item.legKey}/issue`, body: {} }), `issue ${trip.id} ${item.legKey}`);
      }
    });
    out.tripIds.push(trip.id);
    if (index === 0) out.issued += 1; else out.waiting += 1;
  }
  return out;
}

/** A few notes from pilot users about the app; the administrator marks one handled. */
async function seedFeedback(routes: Routes, adminId: string, ids: Record<string, string>, endMonth: string, today: string | null) {
  const notes: Array<{ who: string; page: string; text: string; day: number }> = [
    { who: "sales1", page: "My trips", text: "It would help to see the hotel address on the trip page, not only the hotel name (sample).", day: 6 },
    { who: "ops-mgr", page: "Approvals", text: "When three trips wait at once I would like to approve the ones within policy together (sample).", day: 13 },
    { who: "fin1", page: "Expense review", text: "The VAT column could show which receipts are full tax invoices (sample).", day: 20 },
  ];
  const sent: string[] = [];
  for (const note of notes) {
    at(today ? weekdayBack(addDays(today, -Math.ceil((22 - note.day) / 5))) : weekday(dayOf(endMonth, note.day)), "14:10");
    await asSignedIn(routes, ids[note.who], async (cookie) => {
      sent.push(expectOk(await call(routes.feedback.POST, { cookie, path: "/api/feedback", body: { page: note.page, text: note.text } }), "feedback").note.id);
    });
  }
  at(today ? weekdayBack(addDays(today, -1)) : weekday(dayOf(endMonth, 22)), "10:00");
  await asSignedIn(routes, adminId, async (cookie) => {
    expectOk(await call(routes.feedbackNote.PATCH, { cookie, method: "PATCH", id: sent[0], path: `/api/admin/feedback/${sent[0]}`, body: { handled: true, note: "Passed to the product team for the next release (sample)." } }), "feedback handled");
  });
  return sent.length;
}

async function main() {
  let options: SeedSampleOptions;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
  await bootStore();
  if (db.persistence.kind === "memory") throw new UsageError("SAFIRI_DATA_FILE is :memory:; nothing would be saved.");
  const result = await seedSample({ ...options, log: (line) => console.log(line) });
  await db.flush();
  console.log(`Sample organisation ${result.orgId} ("Kopano Logistics (SAMPLE DATA)", sampleData.sample = true), months ${result.months[0]} to ${result.months[5]}, seed ${options.seed}.`);
  console.log(`People sign in with addresses at @${SAMPLE_EMAIL_DOMAIN}; issue the administrator's setup link with`);
  console.log(`  npx tsx scripts/create-admin.ts --email ${result.adminEmail} --force`);
  console.log("To remove the sample: it cannot be deleted in place (the audit log is append-only).");
  console.log("Restore the backup taken before seeding (npm run backup / npm run restore, docs/DATABASE.zh-CN.md),");
  console.log("or discard this store (its data file, or its database) if it was made for the sample.");
}

if (/seed-sample\.(ts|js|mjs|cjs)$/.test(process.argv[1] ?? "")) {
  main().then(() => shutdownStore()).catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    await shutdownStore().catch(() => {});
    process.exit(error instanceof UsageError ? 2 : 1);
  });
}
