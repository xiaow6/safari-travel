/**
 * Travel spend summary for one organisation and a range of months (Navan
 * study R7). Pure: reads the given state, changes nothing.
 *
 * Every figure here comes from simulated transactions: this build has no
 * real booking, payment or invoicing integration, so each figure object
 * carries `simulated: true` and the response carries `dataBasis`.
 *
 * What is counted
 * - Spend follows the money, not the itinerary. Each booking-pipeline trip
 *   of the organisation with a settled payment (`paymentRecord`) has payment
 *   movements: the original charge, in the month of `paymentRecord.settledAt`,
 *   and each simulated additional charge or refund from a change or
 *   cancellation request (`paymentRecord.adjustments`), in the month of its
 *   own `settledAt`. Months are cut in South African time (UTC+2, no DST).
 *   Gross = original charges + additional charges; refunded = refunds;
 *   net = gross − refunded, and `totalZar` is the net. A cancelled trip keeps
 *   its original charge in its month and shows the refund in the refund's
 *   month.
 * - Splits (cost centre, department of the trip owner, supplier `leg.vendor`,
 *   B-BBEE level, booking VAT by category, travellers, routes) give each
 *   movement to legs: the original charge to the legs as booked then (later
 *   changes undone from `changeRequests[].legs[].from`), a change to −old leg
 *   +new leg, a cancellation to −each cancelled leg. Any part of a movement
 *   that the legs do not explain (e.g. a charge that differs from the leg
 *   sum) is its own "(not attributed to a leg)" line, so every split still
 *   adds up to the net.
 * - Changes and cancellations: requests made in the period by type and
 *   outcome; completed ones, additional charges and refunds by settlement
 *   month.
 * - Policy compliance: booking trips submitted for approval in the period
 *   (first `stage:plan:confirm` audit entry, else `policyAtSubmission.at`),
 *   judged by the policy result recorded at submission
 *   (`trip.policyAtSubmission`, written for every submission). Trips
 *   submitted before that record existed fall back to the outcome stored with
 *   their justification; with neither they count as "not recorded", never
 *   guessed. `recordSource` says how many came from each.
 * - Savings, per trip whose original charge settled in the period and that is
 *   not cancelled, on its current booked legs, against the caps in force at
 *   submission: the tier trip cap (`policyAtSubmission.cap` {tier, capZar};
 *   older records without it: the tier named in the R02 result and the code
 *   constant TIER_CAP_ZAR for it), each hotel leg's city/season cap from
 *   `policyAtSubmission.hotelCaps`, and the approved amount
 *   (`approvedCapZar`). Trips without a record use the owner's current tier
 *   and have no hotel caps; the counts say so.
 * - B-BBEE: share of net spend that went to suppliers recorded at Level
 *   1–PREFERRED_BBEE_MAX_LEVEL (`leg.metadata.bee` / `metadata.bbeeLevel`).
 *   Spend without a level is never counted as preferred; how much there is,
 *   and with which suppliers, is in the response. Null only when no spend in
 *   the period has a level at all (or there is no spend).
 * - Claimable VAT: VAT on the counted legs whose category is deductible input
 *   tax (lib/tax/vat.ts; refunded legs reverse their VAT in the refund's
 *   month), plus VAT on SARS-valid tax invoices of business expense receipts
 *   dated in the period. Reported separately and summed. Allowance lines
 *   (per diem, mileage) never carry VAT.
 * - Expense claims: business expense lines dated in the period by category;
 *   allowance lines are their own category with VAT 0, whatever was typed.
 * - Month on month: each month's net spend against the month before (the
 *   first month against the month before the period).
 * - Top travellers and routes: the same net spend, each movement split
 *   equally between the trip's travellers (remainder cents to the first
 *   listed); a route is the trip's origin → destination as entered.
 * - Approval time: approver decisions (`trip.approvals`, gates `approve` and
 *   `finance-approve`, not automatic ones) decided in the period, measured
 *   from when the decision was asked for: the latest submission or change /
 *   cancellation request (audit) or earlier decision of the trip, whichever
 *   is later, before it.
 * - Decided by the due time: the due time of each decision, in this order:
 *   `dueAt` recorded on the decision or gate (none today); the `dueAt` of the
 *   overdue reminder sent for that gate and round (audit
 *   `approval:sla:overdue`); else rebuilt the way lib/org/approval-sla.ts
 *   computes it, from when the gate started waiting and the approval due-time
 *   setting in force then (audit `admin:approval-sla:update` {from, to}, else
 *   the current setting when it was never changed). No setting in force: no
 *   due time, left out of the share.
 */
import type { DBState } from "../db/store";
import type { ApprovalDecision, AuditLogEntry, BookingLeg, PaymentAdjustment, Trip, TripChangeRequest, User } from "../db/schema";
import type { ApprovalSlaSettings } from "../org/types";
import { addWorkingHours } from "../org/working-time";
import { PREFERRED_BBEE_MAX_LEVEL, TIER_CAP_ZAR } from "../policy/rules";
import { stayCap } from "../policy/hotel-caps";
import { itemFromLeg } from "../policy/trip";
import { VAT_RULES, type VatCategory } from "../tax/vat";

export const REPORT_TIME_ZONE = "Africa/Johannesburg";
/** South Africa has kept UTC+02:00 all year (no daylight saving) since 1944. */
export const REPORT_UTC_OFFSET = "+02:00";
const SA_OFFSET_MS = 2 * 60 * 60 * 1000;
export const MAX_REPORT_MONTHS = 36;

export const DATA_BASIS = {
  simulated: true as const,
  reason: "All bookings, payments and invoices in this build are simulated: no real inventory, card charge or supplier invoice is involved.",
};

/* ------------------------------ period ------------------------------ */

export interface ReportPeriod {
  from: string;
  to: string;
  months: string[];
}

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isMonth(value: string): boolean {
  return MONTH_RE.test(value);
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Month of a timestamp in South African time; undefined for an invalid timestamp. */
export function saMonth(iso: string | undefined): string | undefined {
  if (typeof iso !== "string") return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms + SA_OFFSET_MS).toISOString().slice(0, 7);
}

/** Inclusive month range, or an error message. */
export function makePeriod(from: string, to: string): ReportPeriod | string {
  if (!isMonth(from)) return "from must be a month written YYYY-MM.";
  if (!isMonth(to)) return "to must be a month written YYYY-MM.";
  if (from > to) return "from must not be after to.";
  const months: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) {
    months.push(m);
    if (months.length > MAX_REPORT_MONTHS) return `The period may span at most ${MAX_REPORT_MONTHS} months.`;
  }
  return { from, to, months };
}

/** Start of a month in South African time, as a UTC instant. */
export function monthStartUtc(month: string): string {
  return new Date(Date.parse(`${month}-01T00:00:00.000Z`) - SA_OFFSET_MS).toISOString();
}

/** Twelve months ending with the current South African month. */
export function defaultPeriod(now = Date.now()): ReportPeriod {
  const to = saMonth(new Date(now).toISOString())!;
  return makePeriod(addMonths(to, -11), to) as ReportPeriod;
}

/* ------------------------------ helpers ----------------------------- */

const cents = (zar: number) => Math.round(zar * 100);
/** Entries in each top list. */
export const TOP_LIMIT = 10;
/** Gates decided by an approver (self-confirm and the automatic policy pass are not approvals). */
const APPROVER_STEPS = new Set(["approve", "finance-approve"]);
const zar = (c: number) => c / 100;
const ratio = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null);
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

interface Bucket {
  key: string;
  label: string;
  cents: number;
  trips: Set<string>;
  legs: number;
}

function bucket(map: Map<string, Bucket>, key: string, label: string): Bucket {
  let b = map.get(key);
  if (!b) map.set(key, (b = { key, label, cents: 0, trips: new Set(), legs: 0 }));
  return b;
}

/** Leg B-BBEE level as the policy rules read it (lib/policy/trip.ts itemFromLeg). */
export function legBbeeLevel(leg: BookingLeg): number | undefined {
  const m = (leg.metadata ?? {}) as Record<string, unknown>;
  return finite(m.bee) ? m.bee : finite(m.bbeeLevel) ? m.bbeeLevel : undefined;
}

/**
 * Tier and trip cap recorded at submission. `policyAtSubmission.cap`
 * {tier, capZar} when the record has it (capZar null: the tier has no cap);
 * only older records without it fall back to the tier named in the R02 result
 * message ("… Tier 3 trip cap …"), the cap then being the code constant.
 */
function recordedTierCap(trip: Trip): { tier?: number; capZar?: number; from: "cap-record" | "rule-message" | "none" } {
  const cap = trip.policyAtSubmission?.cap;
  if (cap && Number.isInteger(cap.tier)) {
    return { tier: cap.tier, capZar: cap.capZar === null ? Infinity : finite(cap.capZar) ? cap.capZar : undefined, from: "cap-record" };
  }
  const r02 = trip.policyAtSubmission?.results?.find((r) => r.ruleId === "R02-tier-cap");
  const match = r02?.message?.match(/\bTier (\d)\b/);
  return match ? { tier: Number(match[1]), from: "rule-message" } : { from: "none" };
}

/** Legs that count as spend: not cancelled, with a finite amount. */
export function countedLegs(trip: Trip): BookingLeg[] {
  return (trip.bookings ?? []).filter(live);
}

function live(leg: BookingLeg | undefined): leg is BookingLeg {
  return !!leg && leg.status !== "cancelled" && finite(leg.amountZar);
}

/** Trips whose savings are measured: booking, paid, not cancelled, original charge settled in a month of the period. */
export function spendTrips(state: DBState, orgId: string, period: ReportPeriod): Trip[] {
  const months = new Set(period.months);
  return state.trips.filter((trip) =>
    trip.orgId === orgId &&
    (trip.pipeline ?? "booking") === "booking" &&
    trip.status !== "cancelled" &&
    !!trip.paymentRecord &&
    months.has(saMonth(trip.paymentRecord.settledAt) ?? ""));
}

/** One leg's share of a payment movement, signed; `leg` null is the part no leg explains. */
export interface MovementPart { leg: BookingLeg | null; sign: 1 | -1; cents: number; vatCents: number }

export interface PaymentMovement {
  trip: Trip;
  kind: "original" | "charge" | "refund" | "no-payment";
  at: string;
  month: string | undefined;
  /** Signed cents: positive paid, negative refunded. */
  cents: number;
  changeRequestId?: string;
  parts: MovementPart[];
}

const legPart = (leg: BookingLeg, sign: 1 | -1): MovementPart =>
  ({ leg, sign, cents: sign * cents(leg.amountZar), vatCents: sign * (finite(leg.vatZar) ? cents(leg.vatZar) : 0) });
const requestTime = (r: TripChangeRequest) => Date.parse(r.result?.completedAt ?? r.decidedAt ?? r.requestedAt);

/** The legs as they stood when the original charge settled: completed changes undone, newest first. */
export function originalLegs(trip: Trip): BookingLeg[] {
  const legs = (trip.bookings ?? []).map((leg) => ({ ...leg }));
  const done = (trip.changeRequests ?? []).filter((r) => r.status === "completed").sort((x, y) => requestTime(y) - requestTime(x));
  for (const request of done) for (const entry of request.legs ?? []) if (entry.from) legs[entry.legIndex] = { ...entry.from };
  return legs;
}

/**
 * Every payment movement of a trip: the original charge (net charge less the
 * adjustments), then each completed change or cancellation with its charge
 * or refund (or none, when the amount did not change), each given to legs.
 */
export function paymentMovements(trip: Trip): PaymentMovement[] {
  const record = trip.paymentRecord;
  if (!record) return [];
  const adjustments = record.adjustments ?? [];
  const signed = (a: PaymentAdjustment) => (a.kind === "charge" ? 1 : -1) * cents(a.amountZar);
  const movement = (m: Omit<PaymentMovement, "parts">, parts: MovementPart[]): PaymentMovement => {
    const rest = m.cents - parts.reduce((sum, p) => sum + p.cents, 0);
    return { ...m, parts: rest ? [...parts, { leg: null, sign: rest > 0 ? 1 : -1, cents: rest, vatCents: 0 }] : parts };
  };
  const original = originalLegs(trip).filter(live).map((leg) => legPart(leg, 1));
  // A record without a charged amount (older or hand-made data): the legs as booked.
  const originalCents = finite(record.chargedZar)
    ? cents(record.chargedZar) - adjustments.reduce((sum, a) => sum + signed(a), 0)
    : original.reduce((sum, p) => sum + p.cents, 0);
  const out: PaymentMovement[] = [movement({ trip, kind: "original", at: record.settledAt, month: saMonth(record.settledAt), cents: originalCents }, original)];
  const requestParts = (request: TripChangeRequest | undefined): MovementPart[] => (request?.legs ?? []).flatMap((entry) => [
    ...(live(entry.from) ? [legPart(entry.from, -1)] : []),
    ...(entry.action === "replace" && live(entry.to) ? [legPart(entry.to, 1)] : []),
  ]);
  const requests = new Map((trip.changeRequests ?? []).map((r) => [r.id, r]));
  const settled = new Set<string>();
  for (const a of [...adjustments].sort((x, y) => Date.parse(x.settledAt) - Date.parse(y.settledAt))) {
    settled.add(a.changeRequestId);
    out.push(movement({ trip, kind: a.kind, at: a.settledAt, month: saMonth(a.settledAt), cents: signed(a), changeRequestId: a.changeRequestId }, requestParts(requests.get(a.changeRequestId))));
  }
  for (const request of trip.changeRequests ?? []) {
    if (request.status !== "completed" || settled.has(request.id)) continue;
    const at = request.result?.completedAt ?? request.decidedAt ?? request.requestedAt;
    out.push(movement({ trip, kind: "no-payment", at, month: saMonth(at), cents: 0, changeRequestId: request.id }, requestParts(request)));
  }
  return out;
}

/**
 * A trip cancelled with no refund on record (cancelled before change and
 * cancellation requests recorded refunds): what happened to its money is not
 * known, so it is left out of spend as before and counted instead.
 */
export function cancelledWithoutRefundRecord(trip: Trip): boolean {
  return trip.status === "cancelled" && !(trip.paymentRecord?.adjustments ?? []).some((a) => a.kind === "refund");
}

/** Payment movements of the organisation's booking trips that fall in the given months. */
export function movementsIn(state: DBState, orgId: string, months: Set<string>): PaymentMovement[] {
  return state.trips
    .filter((trip) => trip.orgId === orgId && (trip.pipeline ?? "booking") === "booking" && !!trip.paymentRecord && !cancelledWithoutRefundRecord(trip))
    .flatMap(paymentMovements)
    .filter((m) => months.has(m.month ?? ""));
}

export const UNATTRIBUTED = "(not attributed to a leg)";


/* ------------------------------ due times --------------------------- */

/** Audit actions after which a decision is being asked for (submission, change or cancellation request). */
const ASKED_ACTIONS = new Set(["stage:plan:confirm", "trip:change:requested"]);
/**
 * When the first approval gate starts (again) waiting: lib/org/approval-sla.ts
 * WAIT_STARTS, plus a change or cancellation request, which opens a new round.
 */
const WAIT_STARTS = new Set([
  "approval:route:resolved", "approval:route:re-resolved", "stage:plan:confirm",
  "approval:self-service:escalated", "pipeline:reroute:reapproval", "stage:pay:reroute-reapproval",
  "trip:change:requested",
]);
const REMINDER_ACTION = "approval:sla:overdue";
const SLA_UPDATE_ACTION = "admin:approval-sla:update";
export { SLA_UPDATE_ACTION, REMINDER_ACTION as SLA_REMINDER_ACTION };

/** The approval due-time setting in force at `ms`, from its audit history; the current one when it was never changed. */
export function slaInForce(history: AuditLogEntry[], current: ApprovalSlaSettings | null, ms: number): ApprovalSlaSettings | null {
  let found: ApprovalSlaSettings | null | undefined;
  for (const entry of history) {
    if (Date.parse(entry.at) > ms) break;
    found = (entry.payload as { to?: ApprovalSlaSettings | null }).to ?? null;
  }
  if (found !== undefined) return found;
  if (history.length) return (history[0].payload as { from?: ApprovalSlaSettings | null }).from ?? null;
  return current;
}

function decisionDueAt(
  trip: Trip, decision: ApprovalDecision, decidedMs: number, audit: AuditLogEntry[], history: AuditLogEntry[], current: ApprovalSlaSettings | null,
): { dueAt: number; source: "recorded" | "reminder" | "rebuilt" } | null {
  const round = decision.round ?? 1;
  const gate = trip.approvalWorkflow?.steps?.find((step) => step.key === decision.stepId) as { dueAt?: unknown } | undefined;
  const recorded = [(decision as { dueAt?: unknown }).dueAt, gate?.dueAt].map((v) => (typeof v === "string" ? Date.parse(v) : NaN)).find(Number.isFinite);
  if (recorded !== undefined) return { dueAt: recorded, source: "recorded" };
  const reminder = audit.find((e) => {
    const p = e.payload as { stage?: unknown; round?: unknown; dueAt?: unknown };
    return e.action === REMINDER_ACTION && p.stage === decision.stepId && (p.round ?? 1) === round && typeof p.dueAt === "string" && Date.parse(e.at) <= decidedMs;
  });
  if (reminder) return { dueAt: Date.parse((reminder.payload as { dueAt: string }).dueAt), source: "reminder" };
  let since: number | undefined;
  if (decision.stepId === "finance-approve") {
    const first = trip.approvals.filter((d) => d.stepId === "approve" && (d.round ?? 1) === round && Date.parse(d.decidedAt) <= decidedMs).at(-1);
    since = first ? Date.parse(first.decidedAt) : undefined;
  } else {
    const start = audit.filter((e) => WAIT_STARTS.has(e.action) && Date.parse(e.at) <= decidedMs).at(-1);
    since = start ? Date.parse(start.at) : undefined;
  }
  if (since === undefined || !Number.isFinite(since)) return null;
  const sla = slaInForce(history, current, since);
  if (!sla || !finite(sla.workingHours) || sla.workingHours <= 0) return null;
  const dueAt = addWorkingHours(new Date(since), sla.workingHours, { startHour: sla.dayStartHour ?? 8, endHour: sla.dayEndHour ?? 17 }).getTime();
  return { dueAt, source: "rebuilt" };
}

/* ------------------------------ report ------------------------------ */

export interface SplitRow {
  key: string;
  label: string;
  amountZar: number;
  tripCount: number;
  legCount: number;
  share: number | null;
}

export interface SummaryReport {
  report: "travel-spend-summary";
  orgId: string;
  generatedAt: string;
  dataBasis: typeof DATA_BASIS;
  period: ReportPeriod & {
    timeZone: string;
    utcOffset: string;
    /** Each month runs from 00:00 on the 1st in timeZone; given as UTC instants, end exclusive. */
    monthBoundaries: Array<{ month: string; startUtc: string; endUtc: string }>;
    spendBasis: "payment-settled-month";
  };
  currency: "ZAR";
  spend: {
    simulated: true;
    totalZar: number;
    tripCount: number;
    legCount: number;
    basis: "payment-movements-in-settled-month";
    /** Original charges and additional charges settled in the period. */
    grossZar: number;
    /** Refunds settled in the period. */
    refundedZar: number;
    /** gross − refunded; equals totalZar. */
    netZar: number;
    /** Part of the net that no booked leg explains (shown as its own supplier line); 0 when the legs add up. */
    unattributedZar: number;
    /** Paid trips cancelled with no refund on record, whose charge settled in the period: left out of spend. */
    cancelledWithoutRefundRecord: number;
    /** amountZar is the month's net. */
    byMonth: Array<{ month: string; amountZar: number; grossZar: number; refundedZar: number; tripCount: number; legCount: number; previousMonth: string; changeZar: number; changeShare: number | null }>;
    /** The period's last month against the month before; `partialMonth` when that month has not ended at generatedAt. */
    monthOnMonth: { month: string; previousMonth: string; amountZar: number; previousAmountZar: number; changeZar: number; changeShare: number | null; partialMonth: boolean };
    byCostCentre: SplitRow[];
    byDepartment: SplitRow[];
    bySupplier: SplitRow[];
  };
  compliance: {
    simulated: true;
    basis: "policy-result-stored-at-submission";
    submittedTrips: number;
    /** Where each submitted trip's outcome came from; `none` equals byOutcome.notRecorded. */
    recordSource: { policyAtSubmission: number; justificationOnly: number; none: number };
    withoutOverPolicy: { count: number; share: number | null };
    withJustification: { count: number; share: number | null };
    byOutcome: { within: number; "approval-required": number; over: number; notRecorded: number };
    exceptionsByRule: Array<{ ruleId: string; trips: number }>;
  };
  savings: {
    simulated: true;
    vsTripCap: {
      savedZar: number; tripsUnderCap: number; overCapZar: number; tripsOverCap: number; tripsWithoutCap: number;
      /** Trips whose tier came from the submission record vs. the owner's current tier (no record). */
      capSource: { recordedAtSubmission: number; currentTier: number };
      /** Cap amounts recorded at submission vs. the code constant for the tier (TIER_CAP_ZAR). */
      capAmountSource: { recorded: number; codeConstant: number };
      /** Where a recorded tier came from: policyAtSubmission.cap, or the R02 message of an older record. */
      recordedFrom: { capRecord: number; ruleMessage: number };
    };
    vsHotelCap: {
      basis: "hotel-caps-recorded-at-submission";
      savedZar: number; legsUnderCap: number; overCapZar: number; legsOverCap: number;
      /** Hotel legs whose stay had no cap in the recorded caps (or no caps were configured then). */
      legsWithoutCap: number;
      /** Hotel legs of trips submitted before caps were recorded. */
      legsWithoutRecord: number;
    };
    vsApprovedAmount: { savedZar: number; tripsUnderApproved: number; exceededZar: number; tripsOverApproved: number; tripsWithoutApprovedAmount: number };
  };
  top: {
    simulated: true;
    basis: "spend-split-equally-between-travellers";
    limit: number;
    travellers: Array<{ userId: string; name: string; department: string; amountZar: number; tripCount: number; share: number | null }>;
    routes: Array<{ key: string; origin: string; destination: string; amountZar: number; tripCount: number; share: number | null }>;
  };
  approvals: {
    simulated: true;
    basis: "approver-decisions-decided-in-period";
    decisions: number;
    approved: number;
    declined: number;
    averageHours: number | null;
    medianHours: number | null;
    byStep: Array<{ step: string; decisions: number; averageHours: number | null }>;
    withinDue: {
      /** Share of decisions with a due time that were made by it; null when none has one. */
      share: number | null;
      count: number;
      withDueAt: number;
      withoutDueAt: number;
      /** How each due time was found: recorded on the decision, from the overdue reminder, or rebuilt from the setting in force. */
      dueSource: { recorded: number; reminder: number; rebuilt: number };
      reason: string | null;
    };
  };
  changes: {
    simulated: true;
    basis: "requests-by-request-month-and-payments-by-settled-month";
    /** Requests made in the period, by type; `pending` of those still undecided. */
    requested: { change: number; cancellation: number };
    pending: { change: number; cancellation: number };
    /** Decided in the period. */
    completed: { change: number; cancellation: number };
    declined: { change: number; cancellation: number };
    additionalChargesZar: number;
    additionalChargeCount: number;
    refundsZar: number;
    refundCount: number;
    /** Of refundsZar, refunds of cancelled trips. */
    cancellationRefundsZar: number;
    /** additionalCharges − refunds. */
    netAdjustmentZar: number;
  };
  expenses: {
    simulated: true;
    basis: "receipt-date-month";
    /** Business expense claim lines (personal ones excluded). */
    totalZar: number;
    lineCount: number;
    /** Category "allowance": per diem and mileage lines, always without VAT. */
    byCategory: Array<{ category: string; amountZar: number; vatZar: number; lineCount: number }>;
    allowances: { perDiemZar: number; perDiemLines: number; mileageZar: number; mileageLines: number; distanceKm: number; vatZar: 0 };
    personalZar: number;
    personalLineCount: number;
  };
  bbee: {
    simulated: true;
    preferredMaxLevel: number;
    /** Headline figure: preferred-supplier spend / total spend, or null when not computable. */
    preferredSpendShare: number | null;
    reason: string | null;
    missingField: string | null;
    preferredSpendZar: number;
    knownLevelSpendZar: number;
    unknownLevelSpendZar: number;
    knownLevelShare: number | null;
    /** Share of spend with no supplier level (counted as not preferred). */
    unknownLevelShare: number | null;
    byLevel: Array<{ level: number; amountZar: number; legCount: number }>;
    suppliersWithoutLevel: Array<{ supplier: string; amountZar: number; legCount: number }>;
  };
  vat: {
    simulated: true;
    claimableZar: number;
    bookings: {
      basis: "booked-legs-in-spend";
      claimableZar: number;
      pendingFinanceZar: number;
      notClaimableZar: number;
      unclassifiedZar: number;
      byCategory: Array<{ category: string; inputTaxDeductible: "yes" | "no" | "pending-finance" | "unknown"; vatZar: number; legCount: number }>;
    };
    expenseClaims: {
      basis: "receipt-date-month";
      claimableZar: number;
      invalidInvoiceZar: number;
      personalZar: number;
      validInvoiceCount: number;
      invalidInvoiceCount: number;
    };
  };
  rows: ReportRow[];
}

/** One line of the flat table that the CSV export writes. */
export interface ReportRow {
  section: string;
  key: string;
  label: string;
  month: string;
  amountZar: number | null;
  count: number | null;
  share: number | null;
  note: string;
  simulated: true;
}

/** Business time of an audited step (lib/pipeline/clock.ts); older entries have only `at`. */
function businessAtOf(entry: { at: string; payload?: unknown }): string {
  const value = (entry.payload as Record<string, unknown> | undefined)?.businessAt;
  return typeof value === "string" ? value : entry.at;
}

export function buildSummary(state: DBState, orgId: string, period: ReportPeriod, now = new Date()): SummaryReport {
  const users = new Map<string, User>(state.users.filter((u) => u.orgId === orgId).map((u) => [u.id, u]));
  const costCentres = new Map(state.costCentres.filter((c) => c.orgId === orgId).map((c) => [c.id, c]));
  const months = new Set(period.months);

  /* Spend: payment movements in the period, given to legs */
  const trips = spendTrips(state, orgId, period);
  const movements = movementsIn(state, orgId, months);
  const byMonth = new Map(period.months.map((m) => [m, bucket(new Map(), m, m)]));
  const grossByMonth = new Map(period.months.map((m) => [m, { gross: 0, refunded: 0 }]));
  const byCc = new Map<string, Bucket>();
  const byDept = new Map<string, Bucket>();
  const bySupplier = new Map<string, Bucket>();
  const byLevel = new Map<string, Bucket>();
  const unknownLevel = new Map<string, Bucket>();
  const byTraveller = new Map<string, Bucket>();
  const byRoute = new Map<string, Bucket>();
  const vatByCategory = new Map<string, { category: string; deductible: "yes" | "no" | "pending-finance" | "unknown"; cents: number; legs: number }>();
  let totalCents = 0;
  let legCount = 0;
  let preferredCents = 0;
  let knownLevelCents = 0;
  let unattributedCents = 0;
  const spendTripIds = new Set<string>();
  const savings = { savedCents: 0, under: 0, overCents: 0, over: 0, noCap: 0, recorded: 0, current: 0, capRecorded: 0, capConstant: 0, fromCapRecord: 0, fromRuleMessage: 0 };
  const hotel = { savedCents: 0, under: 0, overCents: 0, over: 0, noCap: 0, noRecord: 0 };
  const approved = { savedCents: 0, under: 0, overCents: 0, over: 0, none: 0 };

  for (const movement of movements) {
    const { trip } = movement;
    const month = movement.month!;
    const cc = costCentres.get(trip.costCentreId);
    const owner = users.get(trip.ownerId);
    spendTripIds.add(trip.id);
    totalCents += movement.cents;
    const money = grossByMonth.get(month)!;
    if (movement.cents > 0) money.gross += movement.cents;
    else money.refunded -= movement.cents;
    for (const part of movement.parts) {
      const c = part.cents;
      const counts = part.leg && part.sign > 0 ? 1 : 0;
      legCount += counts;
      const vendor = part.leg ? part.leg.vendor?.trim() || "(unnamed supplier)" : UNATTRIBUTED;
      if (!part.leg) unattributedCents += c;
      for (const b of [
        byMonth.get(month)!,
        bucket(byCc, cc?.id ?? "(unknown)", cc?.code ?? "(unknown cost centre)"),
        bucket(byDept, owner?.department || "(unknown)", owner?.department || "(unknown department)"),
        bucket(bySupplier, vendor, vendor),
      ]) {
        b.cents += c;
        b.trips.add(trip.id);
        b.legs += counts;
      }
      const level = part.leg ? legBbeeLevel(part.leg) : undefined;
      if (level === undefined) {
        const b = bucket(unknownLevel, vendor, vendor);
        b.cents += c;
        b.legs += counts;
      } else {
        knownLevelCents += c;
        if (level <= PREFERRED_BBEE_MAX_LEVEL) preferredCents += c;
        const b = bucket(byLevel, String(level), String(level));
        b.cents += c;
        b.legs += counts;
      }
      if (!part.leg) continue;
      const category = part.leg.vatCategory && part.leg.vatCategory in VAT_RULES ? (part.leg.vatCategory as VatCategory) : undefined;
      const key = category ?? "(not classified)";
      const row = vatByCategory.get(key) ?? { category: key, deductible: category ? VAT_RULES[category].inputTaxDeductible : "unknown" as const, cents: 0, legs: 0 };
      row.cents += part.vatCents;
      row.legs += counts;
      vatByCategory.set(key, row);
    }

    const travellers = trip.travellerIds?.length ? trip.travellerIds : [trip.ownerId];
    const sign = movement.cents < 0 ? -1 : 1;
    const whole = Math.abs(movement.cents);
    const each = Math.floor(whole / travellers.length);
    travellers.forEach((id, i) => {
      const person = users.get(id);
      const b = bucket(byTraveller, id, person ? `${person.firstName} ${person.lastName}`.trim() : id);
      b.cents += sign * (each + (i < whole - each * travellers.length ? 1 : 0));
      b.trips.add(trip.id);
    });
    const origin = trip.origin?.trim() || "(origin not recorded)";
    const destination = trip.destination?.trim() || "(destination not recorded)";
    const route = bucket(byRoute, `${origin} → ${destination}`, `${origin} → ${destination}`);
    route.cents += movement.cents;
    route.trips.add(trip.id);
  }

  /* Savings: trips whose original charge settled in the period, on their current legs */
  for (const trip of trips) {
    const owner = users.get(trip.ownerId);
    const legs = countedLegs(trip);
    const tripCents = legs.reduce((sum, leg) => sum + cents(leg.amountZar), 0);
    for (const leg of legs) {
      if (leg.kind !== "hotel") continue;
      if (!trip.policyAtSubmission) { hotel.noRecord += 1; continue; }
      const item = itemFromLeg(leg, trip);
      const cap = item.city && item.checkIn && item.nights
        ? stayCap(trip.policyAtSubmission.hotelCaps, { city: item.city, checkIn: item.checkIn, nights: item.nights, rooms: item.rooms ?? 1 })
        : undefined;
      const c = cents(leg.amountZar);
      if (!cap) hotel.noCap += 1;
      else if (cents(cap.allowedZar) >= c) { hotel.savedCents += cents(cap.allowedZar) - c; hotel.under += 1; }
      else { hotel.overCents += c - cents(cap.allowedZar); hotel.over += 1; }
    }

    const atSubmission = recordedTierCap(trip);
    if (atSubmission.from === "cap-record") savings.fromCapRecord += 1;
    if (atSubmission.from === "rule-message") savings.fromRuleMessage += 1;
    const tier = atSubmission.tier ?? owner?.tier;
    if (atSubmission.tier !== undefined || atSubmission.capZar !== undefined) savings.recorded += 1;
    else if (tier !== undefined) savings.current += 1;
    const cap = atSubmission.capZar ?? (tier !== undefined ? TIER_CAP_ZAR[tier] : undefined);
    if (cap !== undefined) {
      if (atSubmission.capZar !== undefined) savings.capRecorded += 1;
      else savings.capConstant += 1;
    }
    if (cap === undefined || !Number.isFinite(cap)) savings.noCap += 1;
    else if (cents(cap) >= tripCents) { savings.savedCents += cents(cap) - tripCents; savings.under += 1; }
    else { savings.overCents += tripCents - cents(cap); savings.over += 1; }

    if (!finite(trip.approvedCapZar)) approved.none += 1;
    else if (cents(trip.approvedCapZar) >= tripCents) { approved.savedCents += cents(trip.approvedCapZar) - tripCents; approved.under += 1; }
    else { approved.overCents += tripCents - cents(trip.approvedCapZar); approved.over += 1; }
  }

  /* Changes and cancellations */
  const changes = {
    requested: { change: 0, cancellation: 0 },
    completed: { change: 0, cancellation: 0 },
    declined: { change: 0, cancellation: 0 },
    pending: { change: 0, cancellation: 0 },
    chargeCents: 0, chargeCount: 0, refundCents: 0, refundCount: 0, cancellationRefundCents: 0,
  };
  for (const trip of state.trips) {
    if (trip.orgId !== orgId || (trip.pipeline ?? "booking") !== "booking") continue;
    for (const request of trip.changeRequests ?? []) {
      const type = request.type === "cancellation" ? "cancellation" : "change";
      if (months.has(saMonth(request.requestedAt) ?? "")) {
        changes.requested[type] += 1;
        if (request.status === "pending") changes.pending[type] += 1;
      }
      const decidedMonth = saMonth(request.result?.completedAt ?? request.decidedAt);
      if (request.status === "completed" && months.has(decidedMonth ?? "")) changes.completed[type] += 1;
      if (request.status === "declined" && months.has(decidedMonth ?? "")) changes.declined[type] += 1;
    }
  }
  for (const movement of movements) {
    if (movement.kind === "charge") { changes.chargeCents += movement.cents; changes.chargeCount += 1; }
    if (movement.kind === "refund") {
      changes.refundCents -= movement.cents;
      changes.refundCount += 1;
      if (movement.trip.changeRequests?.find((r) => r.id === movement.changeRequestId)?.type === "cancellation") changes.cancellationRefundCents -= movement.cents;
    }
  }

  const split = (map: Map<string, Bucket>): SplitRow[] =>
    [...map.values()]
      .map((b) => ({ key: b.key, label: b.label, amountZar: zar(b.cents), tripCount: b.trips.size, legCount: b.legs, share: ratio(b.cents, totalCents) }))
      .sort((a, b) => b.amountZar - a.amountZar || a.label.localeCompare(b.label));

  /* Compliance: submissions in the period */
  const firstSubmission = new Map<string, string>();
  for (const entry of state.auditLog) {
    if (entry.orgId === orgId && entry.subjectKind === "trip" && entry.action === "stage:plan:confirm" && !firstSubmission.has(entry.subjectId)) {
      firstSubmission.set(entry.subjectId, businessAtOf(entry));
    }
  }
  const outcomes = { within: 0, "approval-required": 0, over: 0, notRecorded: 0 };
  const recordSource = { policyAtSubmission: 0, justificationOnly: 0, none: 0 };
  const ruleTrips = new Map<string, number>();
  let submitted = 0;
  let justified = 0;
  for (const trip of state.trips) {
    if (trip.orgId !== orgId || (trip.pipeline ?? "booking") !== "booking") continue;
    const at = firstSubmission.get(trip.id) ?? trip.policyAtSubmission?.at;
    if (!at || !months.has(saMonth(at) ?? "")) continue;
    submitted += 1;
    if (trip.policyJustification?.text?.trim()) justified += 1;
    const record = trip.policyAtSubmission;
    const legacy = trip.policyJustification;
    let outcome: string | undefined;
    let ruleIds: string[] = [];
    if (record) {
      recordSource.policyAtSubmission += 1;
      outcome = record.outcome;
      ruleIds = (record.results ?? []).filter((r) => r.outcome !== "within").map((r) => r.ruleId);
    } else if (legacy) {
      recordSource.justificationOnly += 1;
      outcome = legacy.outcome;
      ruleIds = legacy.ruleIds ?? [];
    } else {
      recordSource.none += 1;
    }
    if (outcome === "within" || outcome === "approval-required" || outcome === "over") outcomes[outcome] += 1;
    else outcomes.notRecorded += 1;
    for (const ruleId of new Set(ruleIds)) ruleTrips.set(ruleId, (ruleTrips.get(ruleId) ?? 0) + 1);
  }
  const withoutOver = submitted - outcomes.over;

  /* Approval time */
  const tripAudit = new Map<string, AuditLogEntry[]>();
  for (const entry of state.auditLog) {
    if (entry.orgId !== orgId || entry.subjectKind !== "trip") continue;
    const list = tripAudit.get(entry.subjectId);
    if (list) list.push(entry);
    else tripAudit.set(entry.subjectId, [entry]);
  }
  const slaHistory = state.auditLog.filter((e) => e.orgId === orgId && e.action === "admin:approval-sla:update").sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  const currentSla = state.organizations.find((o) => o.id === orgId)?.approvalSla ?? null;
  const durations: number[] = [];
  const stepDurations = new Map<string, number[]>();
  const decisionCounts = { approved: 0, declined: 0 };
  const due = { met: 0, withDue: 0, without: 0, recorded: 0, reminder: 0, rebuilt: 0 };
  for (const trip of state.trips) {
    if (trip.orgId !== orgId || (trip.pipeline ?? "booking") !== "booking" || !trip.approvals?.length) continue;
    const audit = tripAudit.get(trip.id) ?? [];
    const askedTimes = audit.filter((e) => ASKED_ACTIONS.has(e.action)).map((e) => Date.parse(e.at)).filter(Number.isFinite);
    if (!askedTimes.length && trip.policyAtSubmission?.at) askedTimes.push(Date.parse(trip.policyAtSubmission.at));
    const decided = trip.approvals
      .map((decision) => ({ decision, ms: Date.parse(decision.decidedAt) }))
      .filter((d) => Number.isFinite(d.ms))
      .sort((a, b) => a.ms - b.ms);
    for (const [i, { decision, ms }] of decided.entries()) {
      if (!APPROVER_STEPS.has(decision.stepId) || decision.decision === "auto") continue;
      if (!months.has(saMonth(decision.decidedAt) ?? "")) continue;
      const askedAt = Math.max(
        ...askedTimes.filter((t) => t <= ms),
        ...decided.slice(0, i).map((d) => d.ms),
      );
      if (!Number.isFinite(askedAt)) continue;
      durations.push(ms - askedAt);
      stepDurations.set(decision.stepId, [...(stepDurations.get(decision.stepId) ?? []), ms - askedAt]);
      if (decision.decision === "decline") decisionCounts.declined += 1;
      else decisionCounts.approved += 1;
      const found = decisionDueAt(trip, decision, ms, audit, slaHistory, currentSla);
      if (!found) { due.without += 1; continue; }
      due.withDue += 1;
      due[found.source] += 1;
      if (ms <= found.dueAt) due.met += 1;
    }
  }
  const hours = (ms: number[]) => (ms.length ? Math.round((ms.reduce((a, b) => a + b, 0) / ms.length / 3_600_000) * 100) / 100 : null);
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted.length
    ? Math.round(((sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) / 3_600_000) * 100) / 100
    : null;

  /* Month on month */
  const previousMonth = addMonths(period.from, -1);
  const previousCents = movementsIn(state, orgId, new Set([previousMonth])).reduce((sum, m) => sum + m.cents, 0);
  const monthCents = period.months.map((m) => byMonth.get(m)!.cents);
  const change = (i: number) => {
    const before = i === 0 ? previousCents : monthCents[i - 1];
    return { previousMonth: addMonths(period.months[i], -1), previousCents: before, changeZar: zar(monthCents[i] - before), changeShare: before > 0 ? Math.round(((monthCents[i] - before) / before) * 10_000) / 10_000 : null };
  };
  const last = period.months.length - 1;
  const lastChange = change(last);

  /* Expense-claim VAT */
  const expenseTrips = new Set(state.trips.filter((t) => t.orgId === orgId && t.pipeline === "expense").map((t) => t.id));
  const receipts = new Map(state.receipts.filter((r) => expenseTrips.has(r.tripId) && months.has(String(r.date ?? "").slice(0, 7))).map((r) => [r.id, r]));
  const expense = { claimable: 0, invalid: 0, personal: 0, valid: 0, invalidCount: 0 };
  for (const invoice of state.vatInvoices) {
    const receipt = receipts.get(invoice.receiptId);
    if (!receipt || receipt.source === "allowance" || !finite(invoice.vatZar)) continue;
    if (receipt.resolution === "personal") { expense.personal += cents(invoice.vatZar); continue; }
    if (invoice.sarsValid) { expense.claimable += cents(invoice.vatZar); expense.valid += 1; }
    else { expense.invalid += cents(invoice.vatZar); expense.invalidCount += 1; }
  }

  /* Expense claim lines: allowances are their own category, never with VAT */
  const expenseLines = { cents: 0, count: 0, personalCents: 0, personalCount: 0 };
  const expenseByCategory = new Map<string, { cents: number; vatCents: number; count: number }>();
  const allowanceTotals = { perDiem: 0, perDiemLines: 0, mileage: 0, mileageLines: 0, km: 0 };
  for (const receipt of receipts.values()) {
    if (!finite(receipt.amountZar)) continue;
    const c = cents(receipt.amountZar);
    if (receipt.resolution === "personal") { expenseLines.personalCents += c; expenseLines.personalCount += 1; continue; }
    const isAllowance = receipt.source === "allowance";
    const key = isAllowance ? "allowance" : receipt.category ?? "other";
    const row = expenseByCategory.get(key) ?? { cents: 0, vatCents: 0, count: 0 };
    row.cents += c;
    row.vatCents += isAllowance || !finite(receipt.vatZar) ? 0 : cents(receipt.vatZar);
    row.count += 1;
    expenseByCategory.set(key, row);
    expenseLines.cents += c;
    expenseLines.count += 1;
    if (isAllowance && receipt.allowance?.kind === "mileage") { allowanceTotals.mileage += c; allowanceTotals.mileageLines += 1; allowanceTotals.km += finite(receipt.allowance.distanceKm) ? receipt.allowance.distanceKm : 0; }
    else if (isAllowance) { allowanceTotals.perDiem += c; allowanceTotals.perDiemLines += 1; }
  }

  const vatRows = [...vatByCategory.values()].sort((a, b) => a.category.localeCompare(b.category));
  const vatSum = (deductible: string) => vatRows.filter((r) => r.deductible === deductible).reduce((s, r) => s + r.cents, 0);
  const bookingClaimable = vatSum("yes");

  const unknownCents = totalCents - knownLevelCents;
  const suppliersWithoutLevel = [...unknownLevel.values()]
    .map((b) => ({ supplier: b.label, amountZar: zar(b.cents), legCount: b.legs }))
    .sort((a, b) => b.amountZar - a.amountZar || a.supplier.localeCompare(b.supplier));
  let bbeeReason: string | null = null;
  let bbeeShare: number | null = null;
  const missingText = () => `Supplier B-BBEE level is not recorded for ${suppliersWithoutLevel.length} supplier(s) carrying ZAR ${zar(unknownCents).toFixed(2)} of ZAR ${zar(totalCents).toFixed(2)} spend in the period (their booked legs have neither metadata.bee nor metadata.bbeeLevel).`;
  if (totalCents === 0) bbeeReason = "No spend in the period.";
  else if (knownLevelCents === 0) bbeeReason = `${missingText()} No spend in the period has a supplier level, so the share is not computed rather than guessed.`;
  else {
    bbeeShare = ratio(preferredCents, totalCents);
    if (unknownCents > 0) bbeeReason = `${missingText()} That spend is counted as not preferred, so the share is a lower bound.`;
  }

  const report: Omit<SummaryReport, "rows"> = {
    report: "travel-spend-summary",
    orgId,
    generatedAt: now.toISOString(),
    dataBasis: DATA_BASIS,
    period: {
      ...period,
      timeZone: REPORT_TIME_ZONE,
      utcOffset: REPORT_UTC_OFFSET,
      monthBoundaries: period.months.map((m) => ({ month: m, startUtc: monthStartUtc(m), endUtc: monthStartUtc(addMonths(m, 1)) })),
      spendBasis: "payment-settled-month",
    },
    currency: "ZAR",
    spend: {
      simulated: true,
      totalZar: zar(totalCents),
      tripCount: spendTripIds.size,
      legCount,
      basis: "payment-movements-in-settled-month",
      grossZar: zar([...grossByMonth.values()].reduce((sum, m) => sum + m.gross, 0)),
      refundedZar: zar([...grossByMonth.values()].reduce((sum, m) => sum + m.refunded, 0)),
      netZar: zar(totalCents),
      unattributedZar: zar(unattributedCents),
      cancelledWithoutRefundRecord: state.trips.filter((t) => t.orgId === orgId && (t.pipeline ?? "booking") === "booking" && !!t.paymentRecord && cancelledWithoutRefundRecord(t) && months.has(saMonth(t.paymentRecord.settledAt) ?? "")).length,
      byMonth: period.months.map((m, i) => {
        const b = byMonth.get(m)!;
        const c = change(i);
        const money = grossByMonth.get(m)!;
        return { month: m, amountZar: zar(b.cents), grossZar: zar(money.gross), refundedZar: zar(money.refunded), tripCount: b.trips.size, legCount: b.legs, previousMonth: c.previousMonth, changeZar: c.changeZar, changeShare: c.changeShare };
      }),
      monthOnMonth: {
        month: period.to, previousMonth: lastChange.previousMonth, amountZar: zar(monthCents[last]), previousAmountZar: zar(lastChange.previousCents),
        changeZar: lastChange.changeZar, changeShare: lastChange.changeShare,
        partialMonth: now.getTime() < Date.parse(monthStartUtc(addMonths(period.to, 1))),
      },
      byCostCentre: split(byCc),
      byDepartment: split(byDept),
      bySupplier: split(bySupplier),
    },
    compliance: {
      simulated: true,
      basis: "policy-result-stored-at-submission",
      submittedTrips: submitted,
      recordSource,
      withoutOverPolicy: { count: withoutOver, share: ratio(withoutOver, submitted) },
      withJustification: { count: justified, share: ratio(justified, submitted) },
      byOutcome: outcomes,
      exceptionsByRule: [...ruleTrips].map(([ruleId, n]) => ({ ruleId, trips: n })).sort((a, b) => a.ruleId.localeCompare(b.ruleId)),
    },
    savings: {
      simulated: true,
      vsTripCap: {
        savedZar: zar(savings.savedCents), tripsUnderCap: savings.under, overCapZar: zar(savings.overCents), tripsOverCap: savings.over, tripsWithoutCap: savings.noCap,
        capSource: { recordedAtSubmission: savings.recorded, currentTier: savings.current },
        capAmountSource: { recorded: savings.capRecorded, codeConstant: savings.capConstant },
        recordedFrom: { capRecord: savings.fromCapRecord, ruleMessage: savings.fromRuleMessage },
      },
      vsHotelCap: {
        basis: "hotel-caps-recorded-at-submission",
        savedZar: zar(hotel.savedCents), legsUnderCap: hotel.under, overCapZar: zar(hotel.overCents), legsOverCap: hotel.over,
        legsWithoutCap: hotel.noCap, legsWithoutRecord: hotel.noRecord,
      },
      vsApprovedAmount: { savedZar: zar(approved.savedCents), tripsUnderApproved: approved.under, exceededZar: zar(approved.overCents), tripsOverApproved: approved.over, tripsWithoutApprovedAmount: approved.none },
    },
    top: {
      simulated: true,
      basis: "spend-split-equally-between-travellers",
      limit: TOP_LIMIT,
      travellers: [...byTraveller.values()]
        .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label))
        .slice(0, TOP_LIMIT)
        .map((b) => ({ userId: b.key, name: b.label, department: users.get(b.key)?.department ?? "(unknown department)", amountZar: zar(b.cents), tripCount: b.trips.size, share: ratio(b.cents, totalCents) })),
      routes: [...byRoute.values()]
        .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label))
        .slice(0, TOP_LIMIT)
        .map((b) => {
          const [origin, destination] = b.key.split(" → ");
          return { key: b.key, origin, destination, amountZar: zar(b.cents), tripCount: b.trips.size, share: ratio(b.cents, totalCents) };
        }),
    },
    approvals: {
      simulated: true,
      basis: "approver-decisions-decided-in-period",
      decisions: durations.length,
      approved: decisionCounts.approved,
      declined: decisionCounts.declined,
      averageHours: hours(durations),
      medianHours: median,
      byStep: [...stepDurations].map(([step, list]) => ({ step, decisions: list.length, averageHours: hours(list) })).sort((a, b) => a.step.localeCompare(b.step)),
      withinDue: {
        share: due.withDue > 0 ? ratio(due.met, due.withDue) : null,
        count: due.met,
        withDueAt: due.withDue,
        withoutDueAt: due.without,
        dueSource: { recorded: due.recorded, reminder: due.reminder, rebuilt: due.rebuilt },
        reason: durations.length === 0
          ? "No approver decision in the period."
          : due.withDue === 0
            ? "No decision in the period had an approval due time in force (the organisation's approval due-time setting was off), so the share is not computed."
            : due.without > 0 ? `${due.without} decision(s) made while no approval due time was in force are left out of the share.` : null,
      },
    },
    changes: {
      simulated: true,
      basis: "requests-by-request-month-and-payments-by-settled-month",
      requested: changes.requested,
      pending: changes.pending,
      completed: changes.completed,
      declined: changes.declined,
      additionalChargesZar: zar(changes.chargeCents),
      additionalChargeCount: changes.chargeCount,
      refundsZar: zar(changes.refundCents),
      refundCount: changes.refundCount,
      cancellationRefundsZar: zar(changes.cancellationRefundCents),
      netAdjustmentZar: zar(changes.chargeCents - changes.refundCents),
    },
    expenses: {
      simulated: true,
      basis: "receipt-date-month",
      totalZar: zar(expenseLines.cents),
      lineCount: expenseLines.count,
      byCategory: [...expenseByCategory].map(([category, r]) => ({ category, amountZar: zar(r.cents), vatZar: zar(r.vatCents), lineCount: r.count })).sort((x, y) => x.category.localeCompare(y.category)),
      allowances: { perDiemZar: zar(allowanceTotals.perDiem), perDiemLines: allowanceTotals.perDiemLines, mileageZar: zar(allowanceTotals.mileage), mileageLines: allowanceTotals.mileageLines, distanceKm: Math.round(allowanceTotals.km * 100) / 100, vatZar: 0 },
      personalZar: zar(expenseLines.personalCents),
      personalLineCount: expenseLines.personalCount,
    },
    bbee: {
      simulated: true,
      preferredMaxLevel: PREFERRED_BBEE_MAX_LEVEL,
      preferredSpendShare: bbeeShare,
      reason: bbeeReason,
      missingField: unknownCents > 0 ? "BookingLeg.metadata.bee (or metadata.bbeeLevel): supplier B-BBEE level" : null,
      preferredSpendZar: zar(preferredCents),
      knownLevelSpendZar: zar(knownLevelCents),
      unknownLevelSpendZar: zar(unknownCents),
      knownLevelShare: ratio(knownLevelCents, totalCents),
      unknownLevelShare: ratio(unknownCents, totalCents),
      byLevel: [...byLevel.values()].map((b) => ({ level: Number(b.key), amountZar: zar(b.cents), legCount: b.legs })).sort((a, b) => a.level - b.level),
      suppliersWithoutLevel,
    },
    vat: {
      simulated: true,
      claimableZar: zar(bookingClaimable + expense.claimable),
      bookings: {
        basis: "booked-legs-in-spend",
        claimableZar: zar(bookingClaimable),
        pendingFinanceZar: zar(vatSum("pending-finance")),
        notClaimableZar: zar(vatSum("no")),
        unclassifiedZar: zar(vatSum("unknown")),
        byCategory: vatRows.map((r) => ({ category: r.category, inputTaxDeductible: r.deductible, vatZar: zar(r.cents), legCount: r.legs })),
      },
      expenseClaims: {
        basis: "receipt-date-month",
        claimableZar: zar(expense.claimable),
        invalidInvoiceZar: zar(expense.invalid),
        personalZar: zar(expense.personal),
        validInvoiceCount: expense.valid,
        invalidInvoiceCount: expense.invalidCount,
      },
    },
  };
  return { ...report, rows: summaryRows(report) };
}

/* ------------------------------ flat rows --------------------------- */

function summaryRows(r: Omit<SummaryReport, "rows">): ReportRow[] {
  const rows: ReportRow[] = [];
  const add = (section: string, key: string, label: string, v: { month?: string; amountZar?: number | null; count?: number | null; share?: number | null; note?: string }) =>
    rows.push({ section, key, label, month: v.month ?? "", amountZar: v.amountZar ?? null, count: v.count ?? null, share: v.share ?? null, note: v.note ?? "", simulated: true });

  add("period", "time-zone", `Months cut at 00:00 ${r.period.timeZone} (UTC${r.period.utcOffset})`, { note: `${r.period.from} to ${r.period.to}` });
  add("spend", "total", "Total spend", { amountZar: r.spend.totalZar, count: r.spend.tripCount, note: `${r.period.from} to ${r.period.to}; trips` });
  add("spend", "gross", "Gross: original and additional charges", { amountZar: r.spend.grossZar });
  add("spend", "refunded", "Refunded", { amountZar: r.spend.refundedZar });
  add("spend", "net", "Net spend (gross − refunded)", { amountZar: r.spend.netZar, note: r.spend.unattributedZar ? `ZAR ${r.spend.unattributedZar.toFixed(2)} not attributed to a booked leg` : "" });
  for (const m of r.spend.byMonth) add("spend-by-month", m.month, m.month, { month: m.month, amountZar: m.amountZar, count: m.tripCount, note: `net; gross ZAR ${m.grossZar.toFixed(2)}, refunded ZAR ${m.refundedZar.toFixed(2)}; trips` });
  for (const m of r.spend.byMonth) add("spend-month-on-month", m.month, `${m.month} against ${m.previousMonth}`, { month: m.month, amountZar: m.changeZar, share: m.changeShare, note: "change in ZAR; share = change / previous month (blank when the previous month had no spend)" });
  const mom = r.spend.monthOnMonth;
  add("spend-month-on-month", "latest", `${mom.month} against ${mom.previousMonth}`, { month: mom.month, amountZar: mom.changeZar, share: mom.changeShare, note: `ZAR ${mom.amountZar.toFixed(2)} against ZAR ${mom.previousAmountZar.toFixed(2)}${mom.partialMonth ? "; month not yet ended" : ""}` });
  const splits: Array<[string, SplitRow[]]> = [["spend-by-cost-centre", r.spend.byCostCentre], ["spend-by-department", r.spend.byDepartment], ["spend-by-supplier", r.spend.bySupplier]];
  for (const [section, list] of splits) {
    for (const s of list) add(section, s.key, s.label, { amountZar: s.amountZar, count: section === "spend-by-supplier" ? s.legCount : s.tripCount, share: s.share, note: section === "spend-by-supplier" ? "legs" : "trips" });
  }
  const c = r.compliance;
  add("compliance", "submitted", "Trips submitted", { count: c.submittedTrips });
  add("compliance", "without-over-policy", "Submitted with no over-policy result", { count: c.withoutOverPolicy.count, share: c.withoutOverPolicy.share, note: `${c.byOutcome.notRecorded} submitted before results were recorded, without one` });
  add("compliance", "with-justification", "Submitted with a justification", { count: c.withJustification.count, share: c.withJustification.share });
  for (const [outcome, n] of Object.entries(c.byOutcome)) add("compliance-by-outcome", outcome, outcome, { count: n });
  for (const e of c.exceptionsByRule) add("compliance-by-rule", e.ruleId, e.ruleId, { count: e.trips, note: "trips" });
  const s = r.savings;
  add("savings", "vs-trip-cap", "Saved against tier trip cap", { amountZar: s.vsTripCap.savedZar, count: s.vsTripCap.tripsUnderCap, note: `over cap ZAR ${s.vsTripCap.overCapZar.toFixed(2)} on ${s.vsTripCap.tripsOverCap} trips; ${s.vsTripCap.tripsWithoutCap} without a cap` });
  add("savings", "vs-hotel-cap", "Saved against hotel caps at submission", { amountZar: s.vsHotelCap.savedZar, count: s.vsHotelCap.legsUnderCap, note: `over cap ZAR ${s.vsHotelCap.overCapZar.toFixed(2)} on ${s.vsHotelCap.legsOverCap} hotel legs; ${s.vsHotelCap.legsWithoutCap} without a cap; ${s.vsHotelCap.legsWithoutRecord} submitted before caps were recorded` });
  add("savings", "vs-approved-amount", "Saved against approved amount", { amountZar: s.vsApprovedAmount.savedZar, count: s.vsApprovedAmount.tripsUnderApproved, note: `exceeded ZAR ${s.vsApprovedAmount.exceededZar.toFixed(2)} on ${s.vsApprovedAmount.tripsOverApproved} trips; ${s.vsApprovedAmount.tripsWithoutApprovedAmount} without an approved amount` });
  for (const t of r.top.travellers) add("top-traveller", t.userId, t.name, { amountZar: t.amountZar, count: t.tripCount, share: t.share, note: `${t.department}; trips; trip spend split equally between travellers` });
  for (const t of r.top.routes) add("top-route", t.key, t.key, { amountZar: t.amountZar, count: t.tripCount, share: t.share, note: "trips" });
  const a = r.approvals;
  add("approvals", "decisions", "Approver decisions in the period", { count: a.decisions, note: `${a.approved} approved, ${a.declined} declined` });
  add("approvals", "average-hours", "Average hours from request to decision", { count: a.averageHours, note: `median ${a.medianHours ?? "n/a"} hours` });
  for (const step of a.byStep) add("approvals-by-step", step.step, step.step, { count: step.decisions, note: `average ${step.averageHours ?? "n/a"} hours` });
  add("approvals", "within-due", "Decided by the due time", { count: a.withinDue.count, share: a.withinDue.share, note: `${a.withinDue.withDueAt} decisions with a due time (${a.withinDue.dueSource.reminder} from reminders, ${a.withinDue.dueSource.rebuilt} rebuilt from the setting in force)${a.withinDue.reason ? `; ${a.withinDue.reason}` : ""}` });
  const ch = r.changes;
  add("changes", "requested-changes", "Change requests made", { count: ch.requested.change, note: `${ch.pending.change} still pending` });
  add("changes", "requested-cancellations", "Cancellation requests made", { count: ch.requested.cancellation, note: `${ch.pending.cancellation} still pending` });
  add("changes", "completed-changes", "Changes carried out", { count: ch.completed.change, note: `${ch.declined.change} declined` });
  add("changes", "completed-cancellations", "Cancellations carried out", { count: ch.completed.cancellation, note: `${ch.declined.cancellation} declined` });
  add("changes", "additional-charges", "Additional charges settled", { amountZar: ch.additionalChargesZar, count: ch.additionalChargeCount });
  add("changes", "refunds", "Refunds settled", { amountZar: ch.refundsZar, count: ch.refundCount, note: `ZAR ${ch.cancellationRefundsZar.toFixed(2)} for cancellations` });
  add("changes", "net-adjustment", "Net of charges and refunds", { amountZar: ch.netAdjustmentZar });
  const ex = r.expenses;
  add("expenses", "total", "Business expense claim lines", { amountZar: ex.totalZar, count: ex.lineCount, note: `personal: ZAR ${ex.personalZar.toFixed(2)} on ${ex.personalLineCount} line(s), not counted` });
  for (const cat of ex.byCategory) add("expenses-by-category", cat.category, cat.category, { amountZar: cat.amountZar, count: cat.lineCount, note: cat.category === "allowance" ? "per diem and mileage; no VAT" : `VAT ZAR ${cat.vatZar.toFixed(2)}` });
  add("expenses", "allowance-per-diem", "Per diem", { amountZar: ex.allowances.perDiemZar, count: ex.allowances.perDiemLines, note: "no VAT" });
  add("expenses", "allowance-mileage", "Mileage", { amountZar: ex.allowances.mileageZar, count: ex.allowances.mileageLines, note: `${ex.allowances.distanceKm} km; no VAT` });
  const b = r.bbee;
  add("bbee", "preferred-spend-share", `Spend with B-BBEE Level 1–${b.preferredMaxLevel} suppliers`, { amountZar: b.preferredSpendZar, share: b.preferredSpendShare, note: b.reason ?? "" });
  add("bbee", "known-level", "Spend with a recorded supplier level", { amountZar: b.knownLevelSpendZar, share: b.knownLevelShare });
  add("bbee", "unknown-level", "Spend without a recorded supplier level", { amountZar: b.unknownLevelSpendZar, share: b.unknownLevelShare, note: b.missingField ?? "" });
  for (const l of b.byLevel) add("bbee-by-level", String(l.level), `Level ${l.level}`, { amountZar: l.amountZar, count: l.legCount, note: "legs" });
  for (const m of b.suppliersWithoutLevel) add("bbee-missing-level", m.supplier, m.supplier, { amountZar: m.amountZar, count: m.legCount, note: "legs" });
  const v = r.vat;
  add("vat", "claimable", "Claimable VAT", { amountZar: v.claimableZar });
  add("vat", "bookings-claimable", "Claimable VAT on bookings", { amountZar: v.bookings.claimableZar });
  add("vat", "bookings-pending-finance", "Booking VAT awaiting finance decision", { amountZar: v.bookings.pendingFinanceZar });
  add("vat", "bookings-not-claimable", "Booking VAT not claimable", { amountZar: v.bookings.notClaimableZar });
  add("vat", "bookings-unclassified", "Booking VAT without a VAT category", { amountZar: v.bookings.unclassifiedZar });
  for (const cat of v.bookings.byCategory) add("vat-by-category", cat.category, cat.category, { amountZar: cat.vatZar, count: cat.legCount, note: `input tax deductible: ${cat.inputTaxDeductible}` });
  add("vat", "expense-claimable", "Claimable VAT on expense receipts (SARS-valid invoices)", { amountZar: v.expenseClaims.claimableZar, count: v.expenseClaims.validInvoiceCount });
  add("vat", "expense-invalid-invoice", "Expense VAT on invoices that are not SARS-valid", { amountZar: v.expenseClaims.invalidInvoiceZar, count: v.expenseClaims.invalidInvoiceCount });
  add("vat", "expense-personal", "Expense VAT on receipts resolved as personal", { amountZar: v.expenseClaims.personalZar });
  return rows;
}

/* ------------------------------ CSV --------------------------------- */

export const CSV_COLUMNS = ["section", "key", "label", "month", "amount_zar", "count", "share", "note", "simulated"] as const;

/** Text cell: quoted when needed; a leading = + - @ tab or CR is neutralised against spreadsheet formulas. */
function textCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const numCell = (value: number | null, digits?: number) => (value === null ? "" : digits === undefined ? String(value) : value.toFixed(digits));

export function summaryCsv(report: SummaryReport): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of report.rows) {
    lines.push([
      textCell(row.section), textCell(row.key), textCell(row.label), textCell(row.month),
      numCell(row.amountZar, 2), numCell(row.count), numCell(row.share), textCell(row.note), "true",
    ].join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
