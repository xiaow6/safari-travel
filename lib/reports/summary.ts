/**
 * Travel spend summary for one organisation and a range of months (Navan
 * study R7). Pure: reads the given state, changes nothing.
 *
 * Every figure here comes from simulated transactions: this build has no
 * real booking, payment or invoicing integration, so each figure object
 * carries `simulated: true` and the response carries `dataBasis`.
 *
 * What is counted
 * - Spend: booking-pipeline trips of the organisation with a settled payment
 *   (`paymentRecord`) that are not cancelled, bucketed by the month of
 *   `paymentRecord.settledAt` in South African time (UTC+2, no DST). The
 *   amount is the sum of the trip's legs that are not cancelled; the split by
 *   cost centre, department (of the trip owner) and supplier (`leg.vendor`)
 *   uses the same legs, so every split adds up to the total.
 * - Policy compliance: booking trips submitted for approval (first
 *   `stage:plan:confirm` audit entry) in the period, judged by the policy
 *   result stored at submission (`policyJustification`). Within-policy
 *   submissions need no reason, so a trip without a stored record is counted
 *   as "not recorded", never guessed.
 * - Savings: per paid trip, the owner's tier trip cap (policy rule R02) and the
 *   approved amount (`approvedCapZar`) minus what was spent.
 * - B-BBEE: share of spend with suppliers at Level 1–PREFERRED_BBEE_MAX_LEVEL,
 *   read from `leg.metadata.bee` / `leg.metadata.bbeeLevel`. When any spend
 *   lacks a level the share is null with the reason and the suppliers missing.
 * - Claimable VAT: VAT on the counted legs whose category is deductible input
 *   tax (lib/tax/vat.ts), plus VAT on SARS-valid tax invoices of business
 *   expense receipts dated in the period. Reported separately and summed.
 */
import type { DBState } from "../db/store";
import type { BookingLeg, Trip, User } from "../db/schema";
import { PREFERRED_BBEE_MAX_LEVEL, TIER_CAP_ZAR } from "../policy/rules";
import type { PolicyJustification } from "../policy/justification";
import { VAT_RULES, type VatCategory } from "../tax/vat";

export const REPORT_TIME_ZONE = "Africa/Johannesburg";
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

/** Twelve months ending with the current South African month. */
export function defaultPeriod(now = Date.now()): ReportPeriod {
  const to = saMonth(new Date(now).toISOString())!;
  return makePeriod(addMonths(to, -11), to) as ReportPeriod;
}

/* ------------------------------ helpers ----------------------------- */

const cents = (zar: number) => Math.round(zar * 100);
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

const justificationOf = (trip: Trip) => (trip as Trip & { policyJustification?: PolicyJustification }).policyJustification;

/** Legs that count as spend: not cancelled, with a finite amount. */
export function countedLegs(trip: Trip): BookingLeg[] {
  return (trip.bookings ?? []).filter((leg) => leg.status !== "cancelled" && finite(leg.amountZar));
}

/** Trips whose spend is in the report: booking, paid, not cancelled, settled in a month of the period. */
export function spendTrips(state: DBState, orgId: string, period: ReportPeriod): Trip[] {
  const months = new Set(period.months);
  return state.trips.filter((trip) =>
    trip.orgId === orgId &&
    (trip.pipeline ?? "booking") === "booking" &&
    trip.status !== "cancelled" &&
    !!trip.paymentRecord &&
    months.has(saMonth(trip.paymentRecord.settledAt) ?? ""));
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
  period: ReportPeriod & { timeZone: string; spendBasis: "payment-settled-month" };
  currency: "ZAR";
  spend: {
    simulated: true;
    totalZar: number;
    tripCount: number;
    legCount: number;
    byMonth: Array<{ month: string; amountZar: number; tripCount: number; legCount: number }>;
    byCostCentre: SplitRow[];
    byDepartment: SplitRow[];
    bySupplier: SplitRow[];
  };
  compliance: {
    simulated: true;
    basis: "policy-result-stored-at-submission";
    submittedTrips: number;
    withoutOverPolicy: { count: number; share: number | null };
    withJustification: { count: number; share: number | null };
    byOutcome: { within: number; "approval-required": number; over: number; notRecorded: number };
    exceptionsByRule: Array<{ ruleId: string; trips: number }>;
  };
  savings: {
    simulated: true;
    vsTripCap: { savedZar: number; tripsUnderCap: number; overCapZar: number; tripsOverCap: number; tripsWithoutCap: number };
    vsApprovedAmount: { savedZar: number; tripsUnderApproved: number; exceededZar: number; tripsOverApproved: number; tripsWithoutApprovedAmount: number };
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

export function buildSummary(state: DBState, orgId: string, period: ReportPeriod, now = new Date()): SummaryReport {
  const users = new Map<string, User>(state.users.filter((u) => u.orgId === orgId).map((u) => [u.id, u]));
  const costCentres = new Map(state.costCentres.filter((c) => c.orgId === orgId).map((c) => [c.id, c]));
  const months = new Set(period.months);

  /* Spend */
  const trips = spendTrips(state, orgId, period);
  const byMonth = new Map(period.months.map((m) => [m, bucket(new Map(), m, m)]));
  const byCc = new Map<string, Bucket>();
  const byDept = new Map<string, Bucket>();
  const bySupplier = new Map<string, Bucket>();
  const byLevel = new Map<string, Bucket>();
  const unknownLevel = new Map<string, Bucket>();
  const vatByCategory = new Map<string, { category: string; deductible: "yes" | "no" | "pending-finance" | "unknown"; cents: number; legs: number }>();
  let totalCents = 0;
  let legCount = 0;
  let preferredCents = 0;
  let knownLevelCents = 0;
  const savings = { savedCents: 0, under: 0, overCents: 0, over: 0, noCap: 0 };
  const approved = { savedCents: 0, under: 0, overCents: 0, over: 0, none: 0 };

  for (const trip of trips) {
    const month = saMonth(trip.paymentRecord!.settledAt)!;
    const cc = costCentres.get(trip.costCentreId);
    const owner = users.get(trip.ownerId);
    const legs = countedLegs(trip);
    let tripCents = 0;
    for (const leg of legs) {
      const c = cents(leg.amountZar);
      tripCents += c;
      legCount += 1;
      const vendor = leg.vendor?.trim() || "(unnamed supplier)";
      for (const b of [
        byMonth.get(month)!,
        bucket(byCc, cc?.id ?? "(unknown)", cc?.code ?? "(unknown cost centre)"),
        bucket(byDept, owner?.department || "(unknown)", owner?.department || "(unknown department)"),
        bucket(bySupplier, vendor, vendor),
      ]) {
        b.cents += c;
        b.trips.add(trip.id);
        b.legs += 1;
      }
      const level = legBbeeLevel(leg);
      if (level === undefined) {
        const b = bucket(unknownLevel, vendor, vendor);
        b.cents += c;
        b.legs += 1;
      } else {
        knownLevelCents += c;
        if (level <= PREFERRED_BBEE_MAX_LEVEL) preferredCents += c;
        const b = bucket(byLevel, String(level), String(level));
        b.cents += c;
        b.legs += 1;
      }
      const category = leg.vatCategory && leg.vatCategory in VAT_RULES ? (leg.vatCategory as VatCategory) : undefined;
      const key = category ?? "(not classified)";
      const row = vatByCategory.get(key) ?? { category: key, deductible: category ? VAT_RULES[category].inputTaxDeductible : "unknown" as const, cents: 0, legs: 0 };
      row.cents += finite(leg.vatZar) ? cents(leg.vatZar) : 0;
      row.legs += 1;
      vatByCategory.set(key, row);
    }
    totalCents += tripCents;

    const cap = owner ? TIER_CAP_ZAR[owner.tier] : undefined;
    if (cap === undefined || !Number.isFinite(cap)) savings.noCap += 1;
    else if (cents(cap) >= tripCents) { savings.savedCents += cents(cap) - tripCents; savings.under += 1; }
    else { savings.overCents += tripCents - cents(cap); savings.over += 1; }

    if (!finite(trip.approvedCapZar)) approved.none += 1;
    else if (cents(trip.approvedCapZar) >= tripCents) { approved.savedCents += cents(trip.approvedCapZar) - tripCents; approved.under += 1; }
    else { approved.overCents += tripCents - cents(trip.approvedCapZar); approved.over += 1; }
  }

  const split = (map: Map<string, Bucket>): SplitRow[] =>
    [...map.values()]
      .map((b) => ({ key: b.key, label: b.label, amountZar: zar(b.cents), tripCount: b.trips.size, legCount: b.legs, share: ratio(b.cents, totalCents) }))
      .sort((a, b) => b.amountZar - a.amountZar || a.label.localeCompare(b.label));

  /* Compliance: submissions in the period */
  const firstSubmission = new Map<string, string>();
  for (const entry of state.auditLog) {
    if (entry.orgId === orgId && entry.subjectKind === "trip" && entry.action === "stage:plan:confirm" && !firstSubmission.has(entry.subjectId)) {
      firstSubmission.set(entry.subjectId, entry.at);
    }
  }
  const outcomes = { within: 0, "approval-required": 0, over: 0, notRecorded: 0 };
  const ruleTrips = new Map<string, number>();
  let submitted = 0;
  let justified = 0;
  for (const trip of state.trips) {
    if (trip.orgId !== orgId || (trip.pipeline ?? "booking") !== "booking") continue;
    const at = firstSubmission.get(trip.id);
    if (!at || !months.has(saMonth(at) ?? "")) continue;
    submitted += 1;
    const record = justificationOf(trip);
    if (!record) { outcomes.notRecorded += 1; continue; }
    if (record.text?.trim()) justified += 1;
    if (record.outcome in outcomes) outcomes[record.outcome] += 1;
    else outcomes.notRecorded += 1;
    for (const ruleId of new Set(record.ruleIds ?? [])) ruleTrips.set(ruleId, (ruleTrips.get(ruleId) ?? 0) + 1);
  }
  const withoutOver = submitted - outcomes.over;

  /* Expense-claim VAT */
  const expenseTrips = new Set(state.trips.filter((t) => t.orgId === orgId && t.pipeline === "expense").map((t) => t.id));
  const receipts = new Map(state.receipts.filter((r) => expenseTrips.has(r.tripId) && months.has(String(r.date ?? "").slice(0, 7))).map((r) => [r.id, r]));
  const expense = { claimable: 0, invalid: 0, personal: 0, valid: 0, invalidCount: 0 };
  for (const invoice of state.vatInvoices) {
    const receipt = receipts.get(invoice.receiptId);
    if (!receipt || !finite(invoice.vatZar)) continue;
    if (receipt.resolution === "personal") { expense.personal += cents(invoice.vatZar); continue; }
    if (invoice.sarsValid) { expense.claimable += cents(invoice.vatZar); expense.valid += 1; }
    else { expense.invalid += cents(invoice.vatZar); expense.invalidCount += 1; }
  }

  const vatRows = [...vatByCategory.values()].sort((a, b) => a.category.localeCompare(b.category));
  const vatSum = (deductible: string) => vatRows.filter((r) => r.deductible === deductible).reduce((s, r) => s + r.cents, 0);
  const bookingClaimable = vatSum("yes");

  const unknownCents = totalCents - knownLevelCents;
  const suppliersWithoutLevel = [...unknownLevel.values()]
    .map((b) => ({ supplier: b.label, amountZar: zar(b.cents), legCount: b.legs }))
    .sort((a, b) => b.amountZar - a.amountZar || a.supplier.localeCompare(b.supplier));
  let bbeeReason: string | null = null;
  if (totalCents === 0) bbeeReason = "No spend in the period.";
  else if (unknownCents > 0) {
    bbeeReason = `Supplier B-BBEE level is not recorded for ${suppliersWithoutLevel.length} supplier(s) carrying ZAR ${zar(unknownCents).toFixed(2)} of ZAR ${zar(totalCents).toFixed(2)} spend in the period: their booked legs have neither metadata.bee nor metadata.bbeeLevel. Only legs built from search offers that carry a rating have one. The share is not computed rather than guessed.`;
  }

  const report: Omit<SummaryReport, "rows"> = {
    report: "travel-spend-summary",
    orgId,
    generatedAt: now.toISOString(),
    dataBasis: DATA_BASIS,
    period: { ...period, timeZone: REPORT_TIME_ZONE, spendBasis: "payment-settled-month" },
    currency: "ZAR",
    spend: {
      simulated: true,
      totalZar: zar(totalCents),
      tripCount: trips.length,
      legCount,
      byMonth: period.months.map((m) => {
        const b = byMonth.get(m)!;
        return { month: m, amountZar: zar(b.cents), tripCount: b.trips.size, legCount: b.legs };
      }),
      byCostCentre: split(byCc),
      byDepartment: split(byDept),
      bySupplier: split(bySupplier),
    },
    compliance: {
      simulated: true,
      basis: "policy-result-stored-at-submission",
      submittedTrips: submitted,
      withoutOverPolicy: { count: withoutOver, share: ratio(withoutOver, submitted) },
      withJustification: { count: justified, share: ratio(justified, submitted) },
      byOutcome: outcomes,
      exceptionsByRule: [...ruleTrips].map(([ruleId, n]) => ({ ruleId, trips: n })).sort((a, b) => a.ruleId.localeCompare(b.ruleId)),
    },
    savings: {
      simulated: true,
      vsTripCap: { savedZar: zar(savings.savedCents), tripsUnderCap: savings.under, overCapZar: zar(savings.overCents), tripsOverCap: savings.over, tripsWithoutCap: savings.noCap },
      vsApprovedAmount: { savedZar: zar(approved.savedCents), tripsUnderApproved: approved.under, exceededZar: zar(approved.overCents), tripsOverApproved: approved.over, tripsWithoutApprovedAmount: approved.none },
    },
    bbee: {
      simulated: true,
      preferredMaxLevel: PREFERRED_BBEE_MAX_LEVEL,
      preferredSpendShare: bbeeReason ? null : ratio(preferredCents, totalCents),
      reason: bbeeReason,
      missingField: unknownCents > 0 ? "BookingLeg.metadata.bee (or metadata.bbeeLevel): supplier B-BBEE level" : null,
      preferredSpendZar: zar(preferredCents),
      knownLevelSpendZar: zar(knownLevelCents),
      unknownLevelSpendZar: zar(unknownCents),
      knownLevelShare: ratio(knownLevelCents, totalCents),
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

  add("spend", "total", "Total spend", { amountZar: r.spend.totalZar, count: r.spend.tripCount, note: `${r.period.from} to ${r.period.to}; trips` });
  for (const m of r.spend.byMonth) add("spend-by-month", m.month, m.month, { month: m.month, amountZar: m.amountZar, count: m.tripCount, note: "trips" });
  const splits: Array<[string, SplitRow[]]> = [["spend-by-cost-centre", r.spend.byCostCentre], ["spend-by-department", r.spend.byDepartment], ["spend-by-supplier", r.spend.bySupplier]];
  for (const [section, list] of splits) {
    for (const s of list) add(section, s.key, s.label, { amountZar: s.amountZar, count: section === "spend-by-supplier" ? s.legCount : s.tripCount, share: s.share, note: section === "spend-by-supplier" ? "legs" : "trips" });
  }
  const c = r.compliance;
  add("compliance", "submitted", "Trips submitted", { count: c.submittedTrips });
  add("compliance", "without-over-policy", "Submitted with no over-policy result", { count: c.withoutOverPolicy.count, share: c.withoutOverPolicy.share, note: `${c.byOutcome.notRecorded} without a stored result` });
  add("compliance", "with-justification", "Submitted with a justification", { count: c.withJustification.count, share: c.withJustification.share });
  for (const [outcome, n] of Object.entries(c.byOutcome)) add("compliance-by-outcome", outcome, outcome, { count: n });
  for (const e of c.exceptionsByRule) add("compliance-by-rule", e.ruleId, e.ruleId, { count: e.trips, note: "trips" });
  const s = r.savings;
  add("savings", "vs-trip-cap", "Saved against tier trip cap", { amountZar: s.vsTripCap.savedZar, count: s.vsTripCap.tripsUnderCap, note: `over cap ZAR ${s.vsTripCap.overCapZar.toFixed(2)} on ${s.vsTripCap.tripsOverCap} trips; ${s.vsTripCap.tripsWithoutCap} without a cap` });
  add("savings", "vs-approved-amount", "Saved against approved amount", { amountZar: s.vsApprovedAmount.savedZar, count: s.vsApprovedAmount.tripsUnderApproved, note: `exceeded ZAR ${s.vsApprovedAmount.exceededZar.toFixed(2)} on ${s.vsApprovedAmount.tripsOverApproved} trips; ${s.vsApprovedAmount.tripsWithoutApprovedAmount} without an approved amount` });
  const b = r.bbee;
  add("bbee", "preferred-spend-share", `Spend with B-BBEE Level 1–${b.preferredMaxLevel} suppliers`, { amountZar: b.preferredSpendZar, share: b.preferredSpendShare, note: b.reason ?? "" });
  add("bbee", "known-level", "Spend with a recorded supplier level", { amountZar: b.knownLevelSpendZar, share: b.knownLevelShare });
  add("bbee", "unknown-level", "Spend without a recorded supplier level", { amountZar: b.unknownLevelSpendZar, note: b.missingField ?? "" });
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
