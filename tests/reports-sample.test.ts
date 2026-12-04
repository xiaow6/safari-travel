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
import type { Trip } from "../lib/db/schema";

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
    const paid = state.trips.filter((t) => t.orgId === org && (t.pipeline ?? "booking") === "booking" && t.status !== "cancelled" && t.paymentRecord && MONTHS.includes(saMonth(t.paymentRecord.settledAt)));
    const total = round2(paid.reduce((s, t) => s + tripTotal(t), 0));
    assert.equal(report.spend.totalZar, total);
    assert.equal(report.spend.tripCount, paid.length);
    const monthly = MONTHS.map((m) => round2(paid.filter((t) => saMonth(t.paymentRecord!.settledAt) === m).reduce((s, t) => s + tripTotal(t), 0)));
    assert.deepEqual(report.spend.byMonth.map((m: { amountZar: number }) => m.amountZar), monthly);
    assert.ok(monthly.every((m) => m > 0));

    const sumBy = (key: (t: Trip) => string) => {
      const map = new Map<string, number>();
      for (const t of paid) map.set(key(t), round2((map.get(key(t)) ?? 0) + tripTotal(t)));
      return map;
    };
    for (const [k, v] of sumBy((t) => t.costCentreId)) assert.equal(report.spend.byCostCentre.find((r: { key: string }) => r.key === k).amountZar, v);
    for (const [k, v] of sumBy((t) => users.get(t.ownerId)!.department)) assert.equal(report.spend.byDepartment.find((r: { key: string }) => r.key === k).amountZar, v);
    const suppliers = new Map<string, number>();
    for (const t of paid) for (const l of t.bookings!) suppliers.set(l.vendor, round2((suppliers.get(l.vendor) ?? 0) + l.amountZar));
    assert.equal(report.spend.bySupplier.length, suppliers.size);
    for (const [k, v] of suppliers) assert.equal(report.spend.bySupplier.find((r: { key: string }) => r.key === k).amountZar, v);

    // Month on month: June against May (no sample spend), then each month against the one before.
    assert.deepEqual(report.spend.byMonth.map((m: { changeZar: number }) => m.changeZar), monthly.map((m, i) => round2(m - (i ? monthly[i - 1] : 0))));
    assert.deepEqual(report.spend.byMonth.map((m: { changeShare: number | null }) => m.changeShare), monthly.map((m, i) => (i ? share(m - monthly[i - 1], monthly[i - 1]) : null)));
    assert.deepEqual(report.spend.monthOnMonth, { month: "2026-11", previousMonth: "2026-10", amountZar: monthly[5], previousAmountZar: monthly[4], changeZar: round2(monthly[5] - monthly[4]), changeShare: share(monthly[5] - monthly[4], monthly[4]), partialMonth: false });

    // Compliance: trips submitted in the period.
    const submitted = state.trips.filter((t) => t.orgId === org && (t.pipeline ?? "booking") === "booking" && t.policyAtSubmission && MONTHS.includes(saMonth(t.policyAtSubmission.at)));
    const outcome = (o: string) => submitted.filter((t) => t.policyAtSubmission!.outcome === o).length;
    assert.equal(report.compliance.submittedTrips, submitted.length);
    assert.deepEqual(report.compliance.byOutcome, { within: outcome("within"), "approval-required": outcome("approval-required"), over: outcome("over"), notRecorded: 0 });
    assert.equal(report.compliance.withoutOverPolicy.count, submitted.length - outcome("over"));
    assert.equal(report.compliance.withJustification.count, submitted.filter((t) => t.policyJustification?.text).length);

    // B-BBEE: a real number now that the sample's legs carry levels.
    const legs = paid.flatMap((t) => t.bookings!);
    const level = (l: { metadata?: Record<string, unknown> }) => l.metadata?.bee as number | undefined;
    const preferred = round2(legs.filter((l) => level(l) !== undefined && level(l)! <= 2).reduce((s, l) => s + l.amountZar, 0));
    const unrated = round2(legs.filter((l) => level(l) === undefined).reduce((s, l) => s + l.amountZar, 0));
    assert.equal(report.bbee.preferredSpendZar, preferred);
    assert.equal(report.bbee.unknownLevelSpendZar, unrated);
    assert.equal(report.bbee.preferredSpendShare, share(preferred, total));
    assert.ok(report.bbee.preferredSpendShare > 0.3 && report.bbee.preferredSpendShare < 0.9);
    assert.deepEqual(report.bbee.suppliersWithoutLevel.map((s: { supplier: string }) => s.supplier), ["Coastal Car Hire"]);

    // Hotel caps at submission: the sample sets a ZAR 2 400 nightly default before any trip.
    const hotels = legs.filter((l) => l.kind === "hotel");
    const allowed = (l: { metadata?: Record<string, unknown> }) => 2400 * (l.metadata!.nights as number) * ((l.metadata!.rooms as number | undefined) ?? 1);
    const under = hotels.filter((l) => l.amountZar <= allowed(l));
    const over = hotels.filter((l) => l.amountZar > allowed(l));
    assert.ok(under.length > 0 && over.length > 0);
    assert.deepEqual(
      { saved: report.savings.vsHotelCap.savedZar, under: report.savings.vsHotelCap.legsUnderCap, over: report.savings.vsHotelCap.overCapZar, overLegs: report.savings.vsHotelCap.legsOverCap, noCap: report.savings.vsHotelCap.legsWithoutCap },
      { saved: round2(under.reduce((s, l) => s + allowed(l) - l.amountZar, 0)), under: under.length, over: round2(over.reduce((s, l) => s + l.amountZar - allowed(l), 0)), overLegs: over.length, noCap: 0 },
    );
    // Trip cap: R02 caps the trip total at the owner's tier, recorded at submission.
    const caps: Record<number, number> = { 1: 12000, 2: 18000, 3: 35000, 4: 100000 };
    const capped = paid.filter((t) => caps[users.get(t.ownerId)!.tier] !== undefined);
    assert.equal(report.savings.vsTripCap.tripsOverCap, capped.filter((t) => tripTotal(t) > caps[users.get(t.ownerId)!.tier]).length);
    assert.equal(report.savings.vsTripCap.savedZar, round2(capped.filter((t) => tripTotal(t) <= caps[users.get(t.ownerId)!.tier]).reduce((s, t) => s + caps[users.get(t.ownerId)!.tier] - tripTotal(t), 0)));
    assert.deepEqual(report.savings.vsTripCap.capSource, { recordedAtSubmission: paid.length, currentTier: 0 });

    // VAT: booking legs by deductibility; SARS-valid invoices of receipts dated in the period.
    const deductible = (l: { vatCategory?: string }) => (tax.VAT_RULES as Record<string, { inputTaxDeductible: string }>)[l.vatCategory ?? ""]?.inputTaxDeductible;
    const vatOf = (d: string) => round2(legs.filter((l) => deductible(l) === d).reduce((s, l) => s + (l.vatZar ?? 0), 0));
    assert.equal(report.vat.bookings.claimableZar, vatOf("yes"));
    assert.equal(report.vat.bookings.pendingFinanceZar, vatOf("pending-finance"));
    const claims = new Set(state.trips.filter((t) => t.orgId === org && t.pipeline === "expense").map((t) => t.id));
    const inPeriod = new Map(state.receipts.filter((r) => claims.has(r.tripId) && MONTHS.includes(r.date.slice(0, 7))).map((r) => [r.id, r]));
    const valid = state.vatInvoices.filter((v) => inPeriod.has(v.receiptId) && v.sarsValid && inPeriod.get(v.receiptId)!.resolution !== "personal");
    assert.equal(report.vat.expenseClaims.claimableZar, round2(valid.reduce((s, v) => s + v.vatZar, 0)));
    assert.equal(report.vat.expenseClaims.validInvoiceCount, valid.length);
    assert.ok(valid.length > 0);
    assert.equal(report.vat.claimableZar, round2(vatOf("yes") + report.vat.expenseClaims.claimableZar));

    // Top travellers (trip spend split equally) and routes.
    const perTraveller = new Map<string, number>();
    for (const t of paid) for (const id of t.travellerIds) perTraveller.set(id, (perTraveller.get(id) ?? 0) + tripTotal(t) / t.travellerIds.length);
    const topTravellers = [...perTraveller].sort((a, b) => b[1] - a[1]).slice(0, 10);
    assert.deepEqual(report.top.travellers.map((t: { userId: string }) => t.userId), topTravellers.map(([id]) => id));
    for (const [i, [, amount]] of topTravellers.entries()) assert.ok(Math.abs(report.top.travellers[i].amountZar - amount) < 0.0101, `${report.top.travellers[i].amountZar} vs ${amount}`);
    const perRoute = new Map<string, number>();
    for (const t of paid) perRoute.set(`${t.origin} → ${t.destination}`, round2((perRoute.get(`${t.origin} → ${t.destination}`) ?? 0) + tripTotal(t)));
    assert.deepEqual(report.top.routes.map((r: { key: string; amountZar: number }) => [r.key, r.amountZar]), [...perRoute].sort((a, b) => b[1] - a[1]));

    // Approval time: from submission (or the previous decision) to each approver decision.
    const waits: number[] = [];
    let declined = 0;
    for (const t of state.trips.filter((x) => x.orgId === org && x.approvals?.length)) {
      let askedAt = Date.parse(t.policyAtSubmission!.at);
      for (const a of t.approvals!) {
        if (a.stepId !== "approve" && a.stepId !== "finance-approve") continue;
        const at = Date.parse(a.decidedAt);
        if (MONTHS.includes(saMonth(a.decidedAt))) {
          waits.push(at - askedAt);
          if (a.decision === "decline") declined += 1;
        }
        askedAt = at;
      }
    }
    assert.equal(report.approvals.decisions, waits.length);
    assert.equal(report.approvals.declined, declined);
    // policyAtSubmission.at and the audit entry are written moments apart: compare to the minute.
    assert.ok(Math.abs(report.approvals.averageHours - waits.reduce((a, b) => a + b, 0) / waits.length / 3_600_000) < 0.02);
    assert.equal(report.approvals.withinDue.share, null);
    assert.match(report.approvals.withinDue.reason, /due time/);

    // CSV carries the new sections.
    for (const section of ["spend-month-on-month", "top-traveller", "top-route", "approvals", "approvals-by-step"]) {
      assert.ok(csv.split("\r\n").some((line) => line.startsWith(`${section},`)), section);
    }
  });
});

describe("reports summary: fields that other branches are adding", () => {
  it("reads a numeric tier and cap at submission first, and approval due times when present", async () => {
    const reports = await import("../lib/reports/summary");
    const state = store.emptyState();
    const ORG = "ORG-fields";
    state.organizations.push({ id: ORG, name: "Fields test" } as never);
    state.users.push({ id: "U1", orgId: ORG, firstName: "Ann", lastName: "One", tier: 1, department: "Sales" } as never);
    const leg = (amountZar: number) => ({ id: `L${amountZar}`, kind: "flight", vendor: "Airline", amountZar, status: "booked" });
    const trip = (id: string, total: number, settledAt: string, policy: Record<string, unknown>, approvals: unknown[], steps: unknown[] = []) => ({
      id, orgId: ORG, pipeline: "booking", ownerId: "U1", travellerIds: ["U1"], origin: "JNB", destination: "CPT",
      startDate: "2026-06-20", endDate: "2026-06-21", costCentreId: "CC", status: "booked", stage: "done",
      bookings: [leg(total)], paymentRecord: { settledAt }, policyAtSubmission: policy, approvals,
      approvalWorkflow: { kind: "single", steps },
    }) as unknown as Trip;
    const at = "2026-06-01T08:00:00.000Z";
    state.trips.push(
      // Numeric fields win over the message (which says Tier 1) and over the code constant.
      trip("T1", 20000, "2026-06-03T10:00:00Z", { at, outcome: "within", results: [{ ruleId: "R02-tier-cap", outcome: "within", message: "Within the Tier 1 trip cap of R 12 000.", tier: 3, capZar: 25000 }], hotelCaps: null },
        [{ stepId: "approve", approverId: "M", decision: "approve", decidedAt: "2026-06-01T10:00:00.000Z", dueAt: "2026-06-02T08:00:00.000Z" }]),
      // Message only: tier from the message, cap from the code constant. Due time on the gate, missed.
      trip("T2", 10000, "2026-06-04T10:00:00Z", { at, outcome: "within", results: [{ ruleId: "R02-tier-cap", outcome: "within", message: "Within the Tier 1 trip cap of R 12 000." }], hotelCaps: null },
        [{ stepId: "approve", approverId: "M", decision: "approve", decidedAt: "2026-06-03T08:00:00.000Z" }],
        [{ key: "approve", actorId: "M", actorName: "M", roleLabel: "Manager", dueAt: "2026-06-02T08:00:00.000Z" }]),
      // No due time anywhere: counted apart.
      trip("T3", 5000, "2026-06-05T10:00:00Z", { at, outcome: "within", results: [], hotelCaps: null },
        [{ stepId: "approve", approverId: "M", decision: "approve", decidedAt: "2026-06-01T12:00:00.000Z" }]),
      // Paid in May: the base for June's month-on-month change.
      trip("T0", 8000, "2026-05-20T10:00:00Z", { at: "2026-05-18T08:00:00.000Z", outcome: "within", results: [], hotelCaps: null }, []),
    );
    const r = reports.buildSummary(state, ORG, reports.makePeriod("2026-06", "2026-06") as never, new Date("2026-07-02T00:00:00Z"));
    assert.deepEqual(r.savings.vsTripCap.capSource, { recordedAtSubmission: 2, currentTier: 1 });
    assert.deepEqual(r.savings.vsTripCap.capAmountSource, { recorded: 1, codeConstant: 2 });
    // T1 25 000 − 20 000; T2 12 000 − 10 000; T3 current tier 1: 12 000 − 5 000.
    assert.equal(r.savings.vsTripCap.savedZar, 5000 + 2000 + 7000);
    assert.deepEqual(
      { share: r.approvals.withinDue.share, count: r.approvals.withinDue.count, withDueAt: r.approvals.withinDue.withDueAt, withoutDueAt: r.approvals.withinDue.withoutDueAt },
      { share: 0.5, count: 1, withDueAt: 2, withoutDueAt: 1 },
    );
    assert.match(r.approvals.withinDue.reason!, /1 decision\(s\) without a due time/);
    assert.deepEqual([r.approvals.decisions, r.approvals.averageHours, r.approvals.medianHours], [3, (2 + 48 + 4) / 3, 4]);
    assert.deepEqual(r.spend.monthOnMonth, { month: "2026-06", previousMonth: "2026-05", amountZar: 35000, previousAmountZar: 8000, changeZar: 27000, changeShare: 3.375, partialMonth: false });
    assert.deepEqual(r.top.routes.map((x) => [x.key, x.amountZar, x.tripCount]), [["JNB → CPT", 35000, 3]]);
  });
});
