/**
 * Sample pilot data (scripts/seed-sample.ts) in a memory store: the seeder's
 * refusals and what it creates, then every figure of the reports summary for
 * the sample organisation checked against an independent recalculation from
 * the store (months via Intl in Africa/Johannesburg, plain sums, no shared
 * helpers). No network, no model, never the ordinary data file.
 */

process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";
delete process.env.SAFIRI_RECEIPT_FILE_DIR;
delete process.env.DATABASE_URL;

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";
import type { BookingLeg, Trip } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let sample: typeof import("../scripts/seed-sample");
let session: typeof import("../lib/auth/session");
let route: typeof import("../app/api/reports/summary/route");
let tax: typeof import("../lib/tax/vat");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const END_MONTH = "2026-11";
const MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];

before(async () => {
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("sample-data tests must not use the network");
  };
  store = await import("../lib/db/store");
  sample = await import("../scripts/seed-sample");
  session = await import("../lib/auth/session");
  route = await import("../app/api/reports/summary/route");
  tax = await import("../lib/tax/vat");
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0);
});

const saMonth = (iso: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit" }).formatToParts(new Date(iso));
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null);
const tripTotal = (t: Trip) => (t.bookings ?? []).filter((l) => l.status !== "cancelled").reduce((s, l) => s + l.amountZar, 0);

describe("sample pilot data", () => {
  it("refuses a store that already has trips, unless --force", async () => {
    store.db.state.trips.push({ id: "TRP-existing", orgId: "ORG-other" } as Trip);
    await assert.rejects(sample.seedSample({ seed: 7, endMonth: END_MONTH }), (e: Error) => e instanceof sample.UsageError && /already has 1 trip/.test(e.message));
    store.db.state.trips.pop();
    assert.equal(store.db.state.organizations.some((o) => o.id === sample.SAMPLE_ORG_ID), false);
  });

  it("checks its arguments", () => {
    assert.deepEqual(sample.parseArgs(["--seed", "12", "--end-month", "2026-03", "--force"]), { seed: 12, endMonth: "2026-03", force: true });
    assert.throws(() => sample.parseArgs(["--end-month", "2026-13"]), sample.UsageError);
    assert.throws(() => sample.parseArgs(["--seed", "x"]), sample.UsageError);
    assert.throws(() => sample.parseArgs(["--wipe"]), sample.UsageError);
    assert.equal(sample.previousSaMonth(Date.parse("2026-12-31T22:30:00Z")), "2026-12"); // already 1 January in SA
  });

  let result: Awaited<ReturnType<typeof import("../scripts/seed-sample").seedSample>>;
  let report: Record<string, any>;
  let csv: string;

  it("seeds a recognisable sample organisation through the pipeline", async () => {
    const realNow = Date.now();
    result = await sample.seedSample({ seed: 7, endMonth: END_MONTH });
    assert.ok(Math.abs(Date.now() - realNow) < 60_000, "the virtual clock is removed afterwards");
    assert.equal(process.env.SAFIRI_DEMO_DATE, undefined);
    const org = store.db.state.organizations.find((o) => o.id === sample.SAMPLE_ORG_ID)!;
    assert.match(org.name, /SAMPLE DATA/);
    assert.equal((org as unknown as { sampleData: { sample: boolean } }).sampleData.sample, true);
    const users = store.db.state.users.filter((u) => u.orgId === org.id);
    assert.ok(users.length >= 15 && users.every((u) => u.email.endsWith(`@${sample.SAMPLE_EMAIL_DOMAIN}`)));
    assert.ok(org.approvalPolicy?.financeApproverId);
    // Base cities (round 10 R5): the organisation default and one per person.
    assert.equal((org as unknown as { defaultBaseCity?: string }).defaultBaseCity, "JNB");
    const people = users.filter((u) => u.role !== "admin");
    assert.ok(people.every((u) => typeof u.baseCity === "string"), "every sample person has a base city");
    assert.ok(people.some((u) => u.baseCity === "CPT") && people.some((u) => u.baseCity === "DUR"), "not everyone starts in Johannesburg");
    const demo = await import("../lib/pipeline/demo");
    const traveller = people.find((u) => u.baseCity === "CPT")!;
    assert.equal(demo.baseCityFor(traveller.id), "Cape Town");
    const brief = demo.parseDemoBrief([{ role: "user", content: "I need to go to Durban on 3 November, back the same day" }], new Date("2026-09-15T09:00:00Z"), { baseCity: demo.baseCityFor(traveller.id) });
    assert.equal(brief.status, "complete", "no departure question for a person with a base city");

    const trips = store.db.state.trips.filter((t) => t.orgId === org.id && (t.pipeline ?? "booking") === "booking");
    assert.ok(trips.length >= 40 && trips.length <= 60, `${trips.length} trips`);
    assert.equal(trips.length, result.trips.total);
    for (const kind of ["self", "single", "dual"]) assert.ok(trips.some((t) => t.approvalWorkflow?.kind === kind), kind);
    assert.ok(trips.some((t) => t.approvals?.some((a) => a.decision === "decline")), "declined");
    assert.ok(trips.some((t) => t.status === "cancelled" && t.approvalWorkflow?.kind === "self"), "cancelled by the traveller");
    assert.ok(trips.some((t) => t.stage === "approve"), "awaiting approval");
    assert.ok(trips.some((t) => t.policyAtSubmission?.outcome === "over" && t.policyJustification?.text), "justified over-policy");
    assert.ok(trips.some((t) => t.policyAtSubmission?.outcome === "within"), "within policy");
    assert.ok(new Set(trips.map((t) => t.costCentreId)).size >= 3);

    // Settlement, decisions and audit fall in their own months, not today.
    const paid = trips.filter((t) => t.paymentRecord);
    assert.deepEqual([...new Set(paid.map((t) => saMonth(t.paymentRecord!.settledAt)))].sort(), MONTHS);
    for (const t of paid) {
      const submitted = Date.parse(t.policyAtSubmission!.at);
      assert.ok(Date.parse(t.paymentRecord!.settledAt) >= submitted);
      const decisions = (t.approvals ?? []).map((a) => Date.parse(a.decidedAt));
      assert.deepEqual(decisions, [...decisions].sort((a, b) => a - b));
    }
    const audit = store.db.state.auditLog.filter((a) => a.orgId === org.id);
    assert.ok(audit.every((a) => a.at < "2026-12-31"), "no real-clock audit entries");
    assert.equal(store.verifyAuditChain(), -1);

    // Expense claims with manual receipts in every queue state.
    const claims = store.db.state.trips.filter((t) => t.orgId === org.id && t.pipeline === "expense");
    assert.equal(claims.length, result.expenseClaims);
    const receipts = store.db.state.receipts.filter((r) => claims.some((c) => c.id === r.tripId));
    const states = new Set(receipts.map((r) => (r as { review?: { state: string } }).review?.state));
    for (const state of ["pending", "awaiting-employee", "auto-approved", "approved", "rejected"]) assert.ok(states.has(state), state);
    assert.ok(receipts.some((r) => (r as { file?: unknown }).file), "receipt documents stored");
    assert.ok(receipts.some((r) => r.receiptAttached === false), "a line without a document");
  });

  it("reports figures that match an independent recalculation", async () => {
    const cfo = store.db.state.users.find((u) => u.orgId === sample.SAMPLE_ORG_ID && u.role === "finance" && u.tier === 4)!;
    process.env.SAFIRI_AUTH_MODE = "required";
    const { token } = session.createSession(cfo.id);
    const get = (format = "") => route.GET(new Request(`http://local/api/reports/summary?from=2026-06&to=2026-11${format}`, { headers: { cookie: `${session.SESSION_COOKIE}=${token}` } }));
    const response = await get();
    assert.equal(response.status, 200);
    report = await response.json();
    csv = await (await get("&format=csv")).text();
    session.revokeSession(token);

    const state = store.db.state;
    const org = sample.SAMPLE_ORG_ID;
    const users = new Map(state.users.filter((u) => u.orgId === org).map((u) => [u.id, u]));
    // Money movements, recalculated here: the original charge in its settlement month, each
    // charge or refund in its own; legs as booked then, and −old/+new legs for each change.
    type Part = { leg: BookingLeg; sign: 1 | -1 };
    type Movement = { trip: Trip; month: string; amount: number; parts: Part[] };
    const booking = state.trips.filter((t) => t.orgId === org && (t.pipeline ?? "booking") === "booking" && t.paymentRecord);
    const movements: Movement[] = [];
    for (const t of booking) {
      const adjustments = t.paymentRecord!.adjustments ?? [];
      const asBooked = t.bookings.map((l) => ({ ...l }));
      for (const c of [...(t.changeRequests ?? [])].reverse()) if (c.status === "completed") for (const e of c.legs) asBooked[e.legIndex] = e.from;
      const adjusted = adjustments.reduce((sum, x) => sum + (x.kind === "charge" ? x.amountZar : -x.amountZar), 0);
      movements.push({ trip: t, month: saMonth(t.paymentRecord!.settledAt), amount: round2(t.paymentRecord!.chargedZar - adjusted), parts: asBooked.filter((l) => l.status !== "cancelled").map((leg) => ({ leg, sign: 1 })) });
      for (const x of adjustments) {
        const c = t.changeRequests!.find((cr) => cr.id === x.changeRequestId)!;
        movements.push({
          trip: t, month: saMonth(x.settledAt), amount: x.kind === "charge" ? x.amountZar : -x.amountZar,
          parts: c.legs.flatMap((e) => [{ leg: e.from, sign: -1 as const }, ...(e.action === "replace" && e.to ? [{ leg: e.to, sign: 1 as const }] : [])]),
        });
      }
    }
    for (const m of movements) assert.equal(round2(m.parts.reduce((sum, p) => sum + p.sign * p.leg.amountZar, 0)), m.amount, `${m.trip.id}: the legs explain the payment`);
    const inPeriod = movements.filter((m) => MONTHS.includes(m.month));
    const total = round2(inPeriod.reduce((sum, m) => sum + m.amount, 0));
    assert.equal(report.spend.totalZar, total);
    assert.deepEqual([report.spend.grossZar, report.spend.refundedZar, report.spend.netZar, report.spend.unattributedZar],
      [round2(inPeriod.filter((m) => m.amount > 0).reduce((sum, m) => sum + m.amount, 0)), round2(-inPeriod.filter((m) => m.amount < 0).reduce((sum, m) => sum + m.amount, 0)), total, 0]);
    assert.ok(report.spend.refundedZar > 0, "the sample has refunds");
    assert.equal(report.spend.tripCount, new Set(inPeriod.map((m) => m.trip.id)).size);
    const monthly = MONTHS.map((month) => round2(inPeriod.filter((m) => m.month === month).reduce((sum, m) => sum + m.amount, 0)));
    assert.deepEqual(report.spend.byMonth.map((m: { amountZar: number }) => m.amountZar), monthly);
    assert.ok(monthly.every((m) => m > 0));
    // The cancellation was paid in one month and refunded in the next.
    const cancelled = booking.find((t) => t.status === "cancelled" && t.paymentRecord!.adjustments?.some((x) => x.kind === "refund"))!;
    assert.notEqual(saMonth(cancelled.paymentRecord!.settledAt), saMonth(cancelled.paymentRecord!.adjustments![0].settledAt));
    const refundMonth = report.spend.byMonth.find((m: { month: string }) => m.month === saMonth(cancelled.paymentRecord!.adjustments![0].settledAt));
    assert.ok(refundMonth.refundedZar >= cancelled.paymentRecord!.adjustments![0].amountZar);

    const sumBy = (key: (t: Trip) => string) => {
      const map = new Map<string, number>();
      for (const m of inPeriod) map.set(key(m.trip), round2((map.get(key(m.trip)) ?? 0) + m.amount));
      return map;
    };
    for (const [k, v] of sumBy((t) => t.costCentreId)) assert.equal(report.spend.byCostCentre.find((r: { key: string }) => r.key === k).amountZar, v);
    for (const [k, v] of sumBy((t) => users.get(t.ownerId)!.department)) assert.equal(report.spend.byDepartment.find((r: { key: string }) => r.key === k).amountZar, v);
    const parts = inPeriod.flatMap((m) => m.parts);
    const suppliers = new Map<string, number>();
    for (const p of parts) suppliers.set(p.leg.vendor, round2((suppliers.get(p.leg.vendor) ?? 0) + p.sign * p.leg.amountZar));
    assert.equal(report.spend.bySupplier.length, suppliers.size);
    for (const [k, v] of suppliers) assert.equal(report.spend.bySupplier.find((r: { key: string }) => r.key === k).amountZar, v);

    // Month on month: June against May (no sample spend), then each month against the one before.
    assert.deepEqual(report.spend.byMonth.map((m: { changeZar: number }) => m.changeZar), monthly.map((m, i) => round2(m - (i ? monthly[i - 1] : 0))));
    assert.deepEqual(report.spend.byMonth.map((m: { changeShare: number | null }) => m.changeShare), monthly.map((m, i) => (i ? share(m - monthly[i - 1], monthly[i - 1]) : null)));
    assert.deepEqual(report.spend.monthOnMonth, { month: "2026-11", previousMonth: "2026-10", amountZar: monthly[5], previousAmountZar: monthly[4], changeZar: round2(monthly[5] - monthly[4]), changeShare: share(monthly[5] - monthly[4], monthly[4]), partialMonth: false });

    // Changes and cancellations.
    const requests = booking.flatMap((t) => (t.changeRequests ?? []).map((c) => ({ t, c })));
    const adjustmentsIn = booking.flatMap((t) => t.paymentRecord!.adjustments ?? []).filter((x) => MONTHS.includes(saMonth(x.settledAt)));
    const amount = (kind: string) => round2(adjustmentsIn.filter((x) => x.kind === kind).reduce((sum, x) => sum + x.amountZar, 0));
    const ofType = (type: string, status?: string) => requests.filter(({ c }) => c.type === type && (!status || c.status === status) && MONTHS.includes(saMonth(c.requestedAt))).length;
    assert.deepEqual(report.changes.requested, { change: ofType("change"), cancellation: ofType("cancellation") });
    assert.deepEqual(report.changes.pending, { change: ofType("change", "pending"), cancellation: ofType("cancellation", "pending") });
    assert.deepEqual(report.changes.completed, { change: ofType("change", "completed"), cancellation: ofType("cancellation", "completed") });
    assert.deepEqual(report.changes.declined, { change: ofType("change", "declined"), cancellation: 0 });
    assert.deepEqual([report.changes.additionalChargesZar, report.changes.refundsZar, report.changes.netAdjustmentZar], [amount("charge"), amount("refund"), round2(amount("charge") - amount("refund"))]);
    assert.deepEqual([result.changes.requested, result.changes.completed, result.changes.declined, result.changes.pending, result.changes.cancellations], [5, 3, 1, 1, 1]);

    // Compliance: trips submitted in the period.
    const submitted = state.trips.filter((t) => t.orgId === org && (t.pipeline ?? "booking") === "booking" && t.policyAtSubmission && MONTHS.includes(saMonth(t.policyAtSubmission.at)));
    const outcome = (o: string) => submitted.filter((t) => t.policyAtSubmission!.outcome === o).length;
    assert.equal(report.compliance.submittedTrips, submitted.length);
    assert.deepEqual(report.compliance.byOutcome, { within: outcome("within"), "approval-required": outcome("approval-required"), over: outcome("over"), notRecorded: 0 });
    assert.equal(report.compliance.withoutOverPolicy.count, submitted.length - outcome("over"));
    assert.equal(report.compliance.withJustification.count, submitted.filter((t) => t.policyJustification?.text).length);

    // B-BBEE over the same leg parts.
    const level = (l: { metadata?: Record<string, unknown> }) => l.metadata?.bee as number | undefined;
    const signedSum = (test: (l: BookingLeg) => boolean) => round2(parts.filter((p) => test(p.leg)).reduce((sum, p) => sum + p.sign * p.leg.amountZar, 0));
    const preferred = signedSum((l) => level(l) !== undefined && level(l)! <= 2);
    const unrated = signedSum((l) => level(l) === undefined);
    assert.equal(report.bbee.preferredSpendZar, preferred);
    assert.equal(report.bbee.unknownLevelSpendZar, unrated);
    assert.equal(report.bbee.preferredSpendShare, share(preferred, total));
    assert.ok(report.bbee.preferredSpendShare > 0.3 && report.bbee.preferredSpendShare < 0.9);
    assert.deepEqual(report.bbee.suppliersWithoutLevel.map((x: { supplier: string }) => x.supplier), ["Coastal Car Hire"]);

    // Savings: trips paid in the period and not cancelled, on their current legs.
    const paid = booking.filter((t) => t.status !== "cancelled" && MONTHS.includes(saMonth(t.paymentRecord!.settledAt)));
    const legs = paid.flatMap((t) => t.bookings!.filter((l) => l.status !== "cancelled"));
    const hotels = legs.filter((l) => l.kind === "hotel");
    const allowed = (l: { metadata?: Record<string, unknown> }) => 2400 * (l.metadata!.nights as number) * ((l.metadata!.rooms as number | undefined) ?? 1);
    const under = hotels.filter((l) => l.amountZar <= allowed(l));
    const over = hotels.filter((l) => l.amountZar > allowed(l));
    assert.ok(under.length > 0 && over.length > 0);
    assert.deepEqual(
      { saved: report.savings.vsHotelCap.savedZar, under: report.savings.vsHotelCap.legsUnderCap, over: report.savings.vsHotelCap.overCapZar, overLegs: report.savings.vsHotelCap.legsOverCap, noCap: report.savings.vsHotelCap.legsWithoutCap },
      { saved: round2(under.reduce((sum, l) => sum + allowed(l) - l.amountZar, 0)), under: under.length, over: round2(over.reduce((sum, l) => sum + l.amountZar - allowed(l), 0)), overLegs: over.length, noCap: 0 },
    );
    // Trip cap: recorded at submission as policyAtSubmission.cap; the tier constants agree with it.
    const caps: Record<number, number> = { 1: 12000, 2: 18000, 3: 35000, 4: 100000 };
    for (const t of paid) assert.equal(t.policyAtSubmission!.cap!.capZar, caps[users.get(t.ownerId)!.tier] ?? null);
    const capped = paid.filter((t) => caps[users.get(t.ownerId)!.tier] !== undefined);
    assert.equal(report.savings.vsTripCap.tripsOverCap, capped.filter((t) => tripTotal(t) > caps[users.get(t.ownerId)!.tier]).length);
    assert.equal(report.savings.vsTripCap.savedZar, round2(capped.filter((t) => tripTotal(t) <= caps[users.get(t.ownerId)!.tier]).reduce((sum, t) => sum + caps[users.get(t.ownerId)!.tier] - tripTotal(t), 0)));
    assert.deepEqual(report.savings.vsTripCap.capSource, { recordedAtSubmission: paid.length, currentTier: 0 });
    assert.deepEqual(report.savings.vsTripCap.recordedFrom, { capRecord: paid.length, ruleMessage: 0 });

    // VAT: booking legs by deductibility (refunded legs reverse); SARS-valid invoices of receipts dated in the period.
    const deductible = (l: { vatCategory?: string }) => (tax.VAT_RULES as Record<string, { inputTaxDeductible: string }>)[l.vatCategory ?? ""]?.inputTaxDeductible;
    const vatOf = (d: string) => round2(parts.filter((p) => deductible(p.leg) === d).reduce((sum, p) => sum + p.sign * (p.leg.vatZar ?? 0), 0));
    assert.equal(report.vat.bookings.claimableZar, vatOf("yes"));
    assert.equal(report.vat.bookings.pendingFinanceZar, vatOf("pending-finance"));
    const claims = new Set(state.trips.filter((t) => t.orgId === org && t.pipeline === "expense").map((t) => t.id));
    const linesInPeriod = state.receipts.filter((r) => claims.has(r.tripId) && MONTHS.includes(r.date.slice(0, 7)));
    const byId = new Map(linesInPeriod.map((r) => [r.id, r]));
    const valid = state.vatInvoices.filter((v) => byId.has(v.receiptId) && v.sarsValid && byId.get(v.receiptId)!.resolution !== "personal");
    assert.equal(report.vat.expenseClaims.claimableZar, round2(valid.reduce((sum, v) => sum + v.vatZar, 0)));
    assert.equal(report.vat.expenseClaims.validInvoiceCount, valid.length);
    assert.ok(valid.length > 0);
    assert.equal(report.vat.claimableZar, round2(vatOf("yes") + report.vat.expenseClaims.claimableZar));

    // Expense lines: allowances their own category, without VAT.
    const business = linesInPeriod.filter((r) => r.resolution !== "personal");
    const allowanceLines = business.filter((r) => r.source === "allowance");
    assert.equal(allowanceLines.length, result.allowanceLines);
    assert.ok(allowanceLines.some((r) => r.allowance?.kind === "per-diem") && allowanceLines.some((r) => r.allowance?.kind === "mileage"));
    const allowanceRow = report.expenses.byCategory.find((c: { category: string }) => c.category === "allowance");
    assert.deepEqual(allowanceRow, { category: "allowance", amountZar: round2(allowanceLines.reduce((sum, r) => sum + r.amountZar, 0)), vatZar: 0, lineCount: allowanceLines.length });
    for (const category of ["flight", "hotel", "ground", "meals", "other"]) {
      const lines = business.filter((r) => r.source !== "allowance" && r.category === category);
      const row = report.expenses.byCategory.find((c: { category: string }) => c.category === category);
      if (!lines.length) { assert.equal(row, undefined, category); continue; }
      assert.deepEqual(row, { category, amountZar: round2(lines.reduce((sum, r) => sum + r.amountZar, 0)), vatZar: round2(lines.reduce((sum, r) => sum + r.vatZar, 0)), lineCount: lines.length });
    }
    assert.equal(report.expenses.totalZar, round2(business.reduce((sum, r) => sum + r.amountZar, 0)));
    assert.equal(report.expenses.allowances.vatZar, 0);

    // Top travellers (each movement split equally) and routes.
    const perTraveller = new Map<string, number>();
    for (const m of inPeriod) for (const id of m.trip.travellerIds) perTraveller.set(id, (perTraveller.get(id) ?? 0) + m.amount / m.trip.travellerIds.length);
    const topTravellers = [...perTraveller].sort((x, y) => y[1] - x[1]).slice(0, 10);
    assert.deepEqual(report.top.travellers.map((t: { userId: string }) => t.userId), topTravellers.map(([id]) => id));
    for (const [i, [, value]] of topTravellers.entries()) assert.ok(Math.abs(report.top.travellers[i].amountZar - value) < 0.0101, `${report.top.travellers[i].amountZar} vs ${value}`);
    const perRoute = new Map<string, number>();
    for (const m of inPeriod) perRoute.set(`${m.trip.origin} → ${m.trip.destination}`, round2((perRoute.get(`${m.trip.origin} → ${m.trip.destination}`) ?? 0) + m.amount));
    assert.deepEqual(report.top.routes.map((r: { key: string; amountZar: number }) => [r.key, r.amountZar]), [...perRoute].sort((x, y) => y[1] - x[1]));

    // Approval time: from submission, a change request or the previous decision to each approver decision;
    // due time 8 working hours (Mon–Fri 08:00–17:00 SAST, public holidays off) from when the gate started waiting.
    const HOLIDAYS = new Set(["2026-06-16", "2026-08-10", "2026-09-24"]);
    const SAST = 2 * 3_600_000;
    const workingMsBetween = (from: number, to: number) => {
      let ms = 0;
      for (let day = Math.floor((from + SAST) / 86_400_000) * 86_400_000; day - SAST < to; day += 86_400_000) {
        const date = new Date(day).toISOString().slice(0, 10);
        const dow = new Date(day).getUTCDay();
        if (dow === 0 || dow === 6 || HOLIDAYS.has(date)) continue;
        const open = Math.max(from, day - SAST + 8 * 3_600_000);
        const close = Math.min(to, day - SAST + 17 * 3_600_000);
        if (close > open) ms += close - open;
      }
      return ms;
    };
    const waits: number[] = [];
    let declined = 0;
    let met = 0;
    for (const t of state.trips.filter((x) => x.orgId === org && x.approvals?.length)) {
      let askedAt = Date.parse(t.policyAtSubmission!.at);
      let waitStart = askedAt;
      const requested = (t.changeRequests ?? []).map((c) => Date.parse(c.requestedAt));
      for (const a of t.approvals!) {
        const at = Date.parse(a.decidedAt);
        const request = requested.filter((r) => r <= at && r > askedAt).at(-1);
        if (request !== undefined) { askedAt = request; waitStart = request; }
        if (a.stepId !== "approve" && a.stepId !== "finance-approve") { askedAt = at; continue; }
        if (MONTHS.includes(saMonth(a.decidedAt))) {
          waits.push(at - askedAt);
          if (a.decision === "decline") declined += 1;
          if (workingMsBetween(a.stepId === "approve" ? waitStart : askedAt, at) <= 8 * 3_600_000) met += 1;
        }
        askedAt = at;
      }
    }
    assert.equal(report.approvals.decisions, waits.length);
    assert.equal(report.approvals.declined, declined);
    // policyAtSubmission.at and the audit entry are written moments apart: compare to the minute.
    assert.ok(Math.abs(report.approvals.averageHours - waits.reduce((x, y) => x + y, 0) / waits.length / 3_600_000) < 0.02);
    const w = report.approvals.withinDue;
    assert.deepEqual([w.withDueAt, w.withoutDueAt, w.count, w.share], [waits.length, 0, met, share(met, waits.length)]);
    assert.ok(met < waits.length, "the overdue approval is late");
    assert.ok(w.dueSource.reminder >= 1 && w.dueSource.reminder + w.dueSource.rebuilt === waits.length);
    assert.ok(result.overdueReminders >= 1);
    const overdue = state.notificationOutbox.filter((n) => (n.kind as string) === "approval-overdue");
    assert.equal(overdue.length, result.overdueReminders);
    assert.match(overdue[0].text, /was due by /);

    // CSV carries the new sections.
    for (const section of ["spend-month-on-month", "top-traveller", "top-route", "approvals", "approvals-by-step", "changes", "expenses", "expenses-by-category"]) {
      assert.ok(csv.split("\r\n").some((line) => line.startsWith(`${section},`)), section);
    }
  });
});

describe("reports summary: fields recorded by other parts of the app", () => {
  const ORG = "ORG-fields";
  const fresh = async () => {
    const reports = await import("../lib/reports/summary");
    const state = store.emptyState();
    state.organizations.push({ id: ORG, name: "Fields test" } as never);
    state.users.push({ id: "U1", orgId: ORG, firstName: "Ann", lastName: "One", tier: 1, department: "Sales" } as never);
    const audit = (subjectId: string, action: string, at: string, payload: Record<string, unknown> = {}, subjectKind = "trip") =>
      state.auditLog.push({ id: `AUD-${state.auditLog.length}`, orgId: ORG, actorId: "X", actorKind: "human", action, subjectKind, subjectId, at, payload } as never);
    return { reports, state, audit };
  };
  const leg = (vendor: string, amountZar: number, extra: Record<string, unknown> = {}) => ({ id: `L-${vendor}-${amountZar}`, kind: "flight", vendor, amountZar, status: "confirmed", ...extra });
  const trip = (id: string, legs: unknown[], payment: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) => ({
    id, orgId: ORG, pipeline: "booking", ownerId: "U1", travellerIds: ["U1"], origin: "JNB", destination: "CPT",
    startDate: "2026-06-20", endDate: "2026-06-21", costCentreId: "CC", status: "booked", stage: "done",
    bookings: legs, approvals: [], approvalWorkflow: { kind: "single", steps: [] },
    ...(payment ? { paymentRecord: { cardLast4: "4242", reference: `PAY-${id}`, ...payment } } : {}), ...extra,
  }) as unknown as Trip;
  const capRecord = (tier: number, capZar: number | null, totalZar: number) => ({ tier, capZar, totalZar, differenceZar: capZar === null ? null : capZar - totalZar, budgetRemainingZar: null });

  it("reads policyAtSubmission.cap first and the R02 message only for older records", async () => {
    const { reports, state } = await fresh();
    const at = "2026-06-01T08:00:00.000Z";
    state.trips.push(
      // The cap record wins over the message (which says Tier 1).
      trip("T1", [leg("Airline", 20000)], { chargedZar: 20000, settledAt: "2026-06-03T10:00:00Z" }, { policyAtSubmission: { at, outcome: "within", results: [{ ruleId: "R02-tier-cap", outcome: "within", message: "Within the Tier 1 trip cap of R 12 000." }], hotelCaps: null, cap: capRecord(3, 25000, 20000) } }),
      // Older record, message only: tier from the message, cap from the code constant.
      trip("T2", [leg("Airline", 10000)], { chargedZar: 10000, settledAt: "2026-06-04T10:00:00Z" }, { policyAtSubmission: { at, outcome: "within", results: [{ ruleId: "R02-tier-cap", outcome: "within", message: "Within the Tier 1 trip cap of R 12 000." }], hotelCaps: null } }),
      // No record: the owner's current tier.
      trip("T3", [leg("Airline", 5000)], { chargedZar: 5000, settledAt: "2026-06-05T10:00:00Z" }),
      // A tier without a cap.
      trip("T4", [leg("Airline", 3000)], { chargedZar: 3000, settledAt: "2026-06-06T10:00:00Z" }, { policyAtSubmission: { at, outcome: "within", results: [], hotelCaps: null, cap: capRecord(5, null, 3000) } }),
      trip("T0", [leg("Airline", 8000)], { chargedZar: 8000, settledAt: "2026-05-20T10:00:00Z" }),
    );
    const r = reports.buildSummary(state, ORG, reports.makePeriod("2026-06", "2026-06") as never, new Date("2026-07-02T00:00:00Z"));
    const v = r.savings.vsTripCap;
    assert.deepEqual(v.capSource, { recordedAtSubmission: 3, currentTier: 1 });
    assert.deepEqual(v.capAmountSource, { recorded: 2, codeConstant: 2 });
    assert.deepEqual(v.recordedFrom, { capRecord: 2, ruleMessage: 1 });
    // T1 25 000 − 20 000; T2 12 000 − 10 000; T3 current tier 1: 12 000 − 5 000; T4 has no cap.
    assert.deepEqual([v.savedZar, v.tripsUnderCap, v.tripsWithoutCap], [5000 + 2000 + 7000, 3, 1]);
    assert.deepEqual(r.spend.monthOnMonth, { month: "2026-06", previousMonth: "2026-05", amountZar: 38000, previousAmountZar: 8000, changeZar: 30000, changeShare: 3.75, partialMonth: false });
  });

  it("finds each decision's due time from the overdue reminder or the due-time setting in force then", async () => {
    const { reports, state, audit } = await fresh();
    const sla = (workingHours: number) => ({ workingHours, dayStartHour: 8, dayEndHour: 17, remind: true });
    // Due times switched on (4 working hours) on 2 June, shortened to 1 hour on 10 June: the current setting.
    audit(ORG, "admin:approval-sla:update", "2026-06-02T00:00:00.000Z", { from: null, to: sla(4) }, "policy");
    audit(ORG, "admin:approval-sla:update", "2026-06-10T00:00:00.000Z", { from: sla(4), to: sla(1) }, "policy");
    state.organizations[0].approvalSla = sla(1) as never;
    const decided = (stepId: string, decidedAt: string, round = 1) => ({ stepId, round, approverId: "M", decision: "approve", decidedAt });
    state.trips.push(
      // Submitted Mon 1 June before due times existed: no due time.
      trip("D1", [leg("Airline", 1000)], { chargedZar: 1000, settledAt: "2026-06-01T12:00:00Z" }, { approvals: [decided("approve", "2026-06-01T10:00:00.000Z")] }),
      // Submitted Tue 2 June 10:00 SAST, decided 3 hours later: met under the 4 hours in force then (missed under today's 1 hour).
      trip("D2", [leg("Airline", 1000)], { chargedZar: 1000, settledAt: "2026-06-02T12:00:00Z" }, { approvals: [decided("approve", "2026-06-02T11:00:00.000Z")] }),
      // Submitted Wed 3 June; an overdue reminder went out; decided after it: missed, due time from the reminder.
      trip("D3", [leg("Airline", 1000)], { chargedZar: 1000, settledAt: "2026-06-03T15:00:00Z" }, { approvals: [decided("approve", "2026-06-03T14:00:00.000Z")] }),
    );
    audit("D1", "stage:plan:confirm", "2026-06-01T08:00:00.000Z");
    audit("D2", "stage:plan:confirm", "2026-06-02T08:00:00.000Z");
    audit("D3", "stage:plan:confirm", "2026-06-03T08:00:00.000Z");
    audit("D3", "approval:sla:overdue", "2026-06-03T13:00:00.000Z", { stage: "approve", round: 1, approverId: "M", dueAt: "2026-06-03T12:00:00.000Z", workingHoursWaited: 5 });
    const r = reports.buildSummary(state, ORG, reports.makePeriod("2026-06", "2026-06") as never, new Date("2026-07-02T00:00:00Z"));
    const w = r.approvals.withinDue;
    assert.deepEqual({ share: w.share, count: w.count, withDueAt: w.withDueAt, withoutDueAt: w.withoutDueAt, dueSource: w.dueSource },
      { share: 0.5, count: 1, withDueAt: 2, withoutDueAt: 1, dueSource: { recorded: 0, reminder: 1, rebuilt: 1 } });
    assert.match(w.reason!, /1 decision\(s\) made while no approval due time was in force/);
    assert.deepEqual([r.approvals.decisions, r.approvals.averageHours, r.approvals.medianHours], [3, round2((2 + 3 + 6) / 3), 3]);
  });

  it("places charges and refunds in the month they settled, keeps every split adding up, and shows allowances apart", async () => {
    const { reports, state } = await fresh();
    const airline = leg("Airline", 4000, { vatZar: 521.74, vatCategory: "air-domestic" });
    const protea = leg("Protea", 6000, { kind: "hotel" });
    const flyNew = leg("FlyNew", 5000, { vatZar: 652.17, vatCategory: "air-domestic" });
    const bus = leg("Bus Co", 3000);
    state.trips.push(
      // Booked in May (10 000); the flight changed in June for an additional charge of 1 000.
      trip("M1", [flyNew, protea], { chargedZar: 11000, settledAt: "2026-05-20T10:00:00Z", adjustments: [{ kind: "charge", amountZar: 1000, reference: "CHG-PAY", settledAt: "2026-06-05T10:00:00Z", changeRequestId: "CHG-1" }] }, {
        changeRequests: [{ id: "CHG-1", type: "change", reason: "Moved by a day", requestedBy: "U1", requestedAt: "2026-06-04T10:00:00Z", fromStage: "done", round: 2, status: "completed",
          legs: [{ legIndex: 0, action: "replace", from: airline, to: flyNew }], currentTotalZar: 10000, proposedTotalZar: 11000, deltaZar: 1000, decidedAt: "2026-06-05T09:00:00Z",
          result: { completedAt: "2026-06-05T10:00:00Z", paymentDeltaZar: 1000, paymentReference: "CHG-PAY", cancelledReferences: [], newReferences: [] } }],
      }),
      // Booked in June (3 000), cancelled 2 July (SAST) with a full refund.
      trip("M2", [{ ...bus, status: "cancelled" }], { chargedZar: 0, settledAt: "2026-06-10T10:00:00Z", adjustments: [{ kind: "refund", amountZar: 3000, reference: "RFD-1", settledAt: "2026-07-01T22:30:00Z", changeRequestId: "CHG-2" }] }, {
        status: "cancelled", stage: "cancelled",
        changeRequests: [{ id: "CHG-2", type: "cancellation", reason: "Client cancelled", requestedBy: "U1", requestedAt: "2026-07-01T08:00:00Z", fromStage: "done", round: 2, status: "completed",
          legs: [{ legIndex: 0, action: "cancel", from: bus }], currentTotalZar: 3000, proposedTotalZar: 0, deltaZar: -3000, decidedAt: "2026-07-01T22:00:00Z",
          result: { completedAt: "2026-07-01T22:30:00Z", paymentDeltaZar: -3000, paymentReference: "RFD-1", cancelledReferences: [], newReferences: [] } }],
      }),
      // Charged 2 500 for legs of 2 000: 500 the legs do not explain.
      trip("M3", [leg("Walk Air", 2000)], { chargedZar: 2500, settledAt: "2026-06-15T10:00:00Z" }),
      // Cancelled before refunds were recorded: left out, counted.
      trip("M4", [{ ...leg("Gone Air", 900), status: "cancelled" }], { chargedZar: 900, settledAt: "2026-06-16T10:00:00Z" }, { status: "cancelled", stage: "cancelled" }),
      // A pending change request made in June.
      trip("M5", [leg("Stay Air", 700)], { chargedZar: 700, settledAt: "2026-04-16T10:00:00Z" }, {
        changeRequests: [{ id: "CHG-3", type: "change", reason: "Maybe later", requestedBy: "U1", requestedAt: "2026-06-20T10:00:00Z", fromStage: "done", round: 2, status: "pending", legs: [], currentTotalZar: 700, proposedTotalZar: 700, deltaZar: 0 }],
      }),
    );
    // Expense claim: per diem (with a VAT figure typed in by mistake and an invoice), mileage, a hotel receipt, a personal line.
    state.trips.push({ id: "E1", orgId: ORG, pipeline: "expense", ownerId: "U1", travellerIds: ["U1"], bookings: [], approvals: [] } as unknown as Trip);
    state.receipts.push(
      { id: "R-pd", tripId: "E1", vendor: "Per diem", amountZar: 1500, vatZar: 195, date: "2026-06-12", category: "meals", status: "matched", source: "allowance", allowance: { kind: "per-diem", region: "domestic", days: [] } },
      { id: "R-km", tripId: "E1", vendor: "Mileage", amountZar: 420.5, vatZar: 0, date: "2026-06-13", category: "ground", status: "matched", source: "allowance", allowance: { kind: "mileage", date: "2026-06-13", distanceKm: 87, route: "JNB–PTA", vehicle: "own", ratePerKmZar: 4.84, effectiveFrom: "2026-03-01" } },
      { id: "R-ht", tripId: "E1", vendor: "Hotel", amountZar: 2300, vatZar: 300, date: "2026-06-14", category: "hotel", status: "matched" },
      { id: "R-me", tripId: "E1", vendor: "Lunch", amountZar: 100, vatZar: 13.04, date: "2026-06-14", category: "meals", status: "matched", resolution: "personal" },
    );
    state.vatInvoices.push({ receiptId: "R-pd", vatZar: 195, sarsValid: true } as never, { receiptId: "R-ht", vatZar: 300, sarsValid: true } as never);

    const may = reports.buildSummary(state, ORG, reports.makePeriod("2026-05", "2026-05") as never, new Date("2026-08-02T00:00:00Z"));
    assert.equal(may.spend.totalZar, 10000, "original charge = net charge less the later adjustment");
    assert.deepEqual(may.spend.bySupplier.map((x) => [x.label, x.amountZar]), [["Protea", 6000], ["Airline", 4000]], "legs as booked then");

    const r = reports.buildSummary(state, ORG, reports.makePeriod("2026-06", "2026-07") as never, new Date("2026-08-02T00:00:00Z"));
    assert.deepEqual([r.spend.grossZar, r.spend.refundedZar, r.spend.netZar, r.spend.totalZar], [6500, 3000, 3500, 3500]);
    assert.deepEqual(r.spend.byMonth.map((m) => [m.month, m.grossZar, m.refundedZar, m.amountZar]), [["2026-06", 6500, 0, 6500], ["2026-07", 0, 3000, -3000]]);
    assert.equal(r.spend.monthOnMonth.previousAmountZar, 6500);
    assert.deepEqual([r.spend.tripCount, r.spend.unattributedZar, r.spend.cancelledWithoutRefundRecord], [3, 500, 1]);
    assert.deepEqual(r.spend.bySupplier.map((x) => [x.label, x.amountZar]), [
      ["FlyNew", 5000], ["Walk Air", 2000], [reports.UNATTRIBUTED, 500], ["Bus Co", 0], ["Airline", -4000],
    ]);
    for (const split of [r.spend.byMonth, r.spend.byCostCentre, r.spend.byDepartment, r.spend.bySupplier, r.top.travellers, r.top.routes] as Array<Array<{ amountZar: number }>>) {
      assert.equal(round2(split.reduce((sum, x) => sum + x.amountZar, 0)), r.spend.netZar);
    }
    assert.equal(r.vat.bookings.claimableZar, round2(652.17 - 521.74), "the replaced flight's VAT reverses");
    assert.deepEqual(r.changes, {
      simulated: true, basis: "requests-by-request-month-and-payments-by-settled-month",
      requested: { change: 2, cancellation: 1 }, pending: { change: 1, cancellation: 0 },
      completed: { change: 1, cancellation: 1 }, declined: { change: 0, cancellation: 0 },
      additionalChargesZar: 1000, additionalChargeCount: 1, refundsZar: 3000, refundCount: 1, cancellationRefundsZar: 3000, netAdjustmentZar: -2000,
    });
    assert.deepEqual(r.expenses.byCategory, [
      { category: "allowance", amountZar: 1920.5, vatZar: 0, lineCount: 2 },
      { category: "hotel", amountZar: 2300, vatZar: 300, lineCount: 1 },
    ]);
    assert.deepEqual([r.expenses.totalZar, r.expenses.lineCount, r.expenses.personalZar, r.expenses.personalLineCount], [4220.5, 3, 100, 1]);
    assert.deepEqual(r.expenses.allowances, { perDiemZar: 1500, perDiemLines: 1, mileageZar: 420.5, mileageLines: 1, distanceKm: 87, vatZar: 0 });
    assert.equal(r.vat.expenseClaims.claimableZar, 300, "an allowance line never counts as claimable VAT");
    const csv = reports.summaryCsv(r);
    for (const key of ["spend,gross,", "spend,refunded,", "spend,net,", "changes,refunds,", "expenses-by-category,allowance,", "expenses,allowance-mileage,"]) assert.ok(csv.includes(key), key);
  });
});
