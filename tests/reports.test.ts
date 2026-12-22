/**
 * GET /api/reports/summary: every figure reconciled against a small seeded
 * data set (hand-built, expected values written out), a second organisation
 * whose data must not leak in, access rules, parameters and the CSV export;
 * then a real scenario run reconciled against an independent recomputation
 * from the store. Memory store, no network, no model.
 */

process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";

import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import type { BookingLeg, Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let session: typeof import("../lib/auth/session");
let reports: typeof import("../lib/reports/summary");
let route: typeof import("../app/api/reports/summary/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let tax: typeof import("../lib/tax/vat");

const originalFetch = globalThis.fetch;
let networkCalls = 0;

before(async () => {
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("report tests must not use the network");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  session = await import("../lib/auth/session");
  reports = await import("../lib/reports/summary");
  route = await import("../app/api/reports/summary/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  tax = await import("../lib/tax/vat");
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0);
});

/* ----------------------------- fixture ------------------------------ */

const A = "ORG-report-a";
const B = "ORG-report-b";
const FIN_A = "USR-rep-fin-a";
const ADMIN_A = "USR-rep-admin-a";
const EMP_A1 = "USR-rep-a1"; // tier 1 (cap 12 000), Sales
const EMP_A2 = "USR-rep-a2"; // tier 3 (cap 35 000), Engineering
const ADMIN_B = "USR-rep-admin-b";
const EMP_B = "USR-rep-b";

const person = (id: string, orgId: string, role: User["role"], tier: User["tier"], department: string, costCentreId: string): User =>
  ({ id, orgId, role, tier, department, costCentreId, email: `${id.toLowerCase()}@example.test`, firstName: "Test", lastName: id } as User);

const leg = (vendor: string, kind: BookingLeg["kind"], amountZar: number, vatZar: number, vatCategory: string, bee?: number, status: BookingLeg["status"] = "confirmed"): BookingLeg =>
  ({ vendor, kind, amountZar, vatZar, vatCategory, status, reference: `PNR-${vendor}`, source: "demo", metadata: bee === undefined ? {} : { bee } } as BookingLeg);

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

let CUR: string;
let M2: string; // two months ago: period start
let M1: string; // last month

function trip(id: string, orgId: string, ownerId: string, costCentreId: string, extra: Partial<Trip>): Trip {
  return {
    id, orgId, ownerId, costCentreId, pattern: "03", pipeline: "booking", travellerIds: [ownerId],
    destination: "Cape Town", startDate: "2026-09-20", endDate: "2026-09-22", status: "booked", stage: "done",
    totalZar: 0, bookings: [], approvals: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  } as Trip;
}

const paid = (settledAt: string, chargedZar: number) => ({ paymentRecord: { chargedZar, cardLast4: "4242", settledAt, reference: "PAY-SIM" } });
const justification = (outcome: string, ruleIds: string[]) =>
  ({ policyJustification: { text: "Client meeting cannot move.", submittedBy: "x", at: new Date().toISOString(), outcome, ruleIds, round: 1 } }) as unknown as Partial<Trip>;

/** policyAtSubmission as lib/policy records it: the R02 result names the tier. */
const submission = (outcome: string, tier: number, extra: Array<{ ruleId: string; outcome: string }>, hotelCaps: unknown) => ({
  policyAtSubmission: {
    round: 1, at: new Date().toISOString(), outcome, hotelCaps,
    results: [
      { ruleId: "R02-tier-cap", outcome: "within", overByZar: null, message: `Within the Tier ${tier} trip cap of R 1.` },
      ...extra.map((r) => ({ ...r, overByZar: null, message: r.ruleId })),
    ],
  },
}) as unknown as Partial<Trip>;

function seedFixture() {
  seed(42);
  store.db.bootstrapped = true;
  CUR = reports.saMonth(new Date().toISOString())!;
  M2 = reports.addMonths(CUR, -2);
  M1 = reports.addMonths(CUR, -1);
  const M3 = reports.addMonths(CUR, -3);
  const M4 = reports.addMonths(CUR, -4);
  const s = store.db.state;
  // Today's caps differ from those recorded at submission: the report must use the recorded ones.
  s.organizations.push(
    { id: A, name: "Report A", country: "ZA", hotelCaps: { defaultNightlyCapZar: 5000, seasons: [], cities: [] } } as never,
    { id: B, name: "Report B", country: "KE" } as never,
  );
  s.costCentres.push(
    { id: "CC-A1", orgId: A, legalEntityId: "LE", code: "SAL-100", ownerId: EMP_A1, budgetZarFy: 1e6, spentZarFy: 0, fiscalYear: 2026 },
    { id: "CC-A2", orgId: A, legalEntityId: "LE", code: "ENG-200", ownerId: EMP_A2, budgetZarFy: 1e6, spentZarFy: 0, fiscalYear: 2026 },
    { id: "CC-B1", orgId: B, legalEntityId: "LE", code: "LEAK-900", ownerId: EMP_B, budgetZarFy: 1e6, spentZarFy: 0, fiscalYear: 2026 },
  );
  s.users.push(
    person(FIN_A, A, "finance", 3, "Finance", "CC-A1"),
    person(ADMIN_A, A, "admin", 3, "IT", "CC-A1"),
    person(EMP_A1, A, "employee", 1, "Sales", "CC-A1"),
    person(EMP_A2, A, "employee", 3, "Engineering", "CC-A2"),
    person(ADMIN_B, B, "admin", 3, "IT", "CC-B1"),
    person(EMP_B, B, "employee", 2, "Leakage", "CC-B1"),
  );
  s.trips.push(
    // In period (M2). Submitted as Tier 2 (cap 18 000; the owner is Tier 1 today) → saved 11 000.
    // Hotel: CPT cap recorded at submission 1 000/night × 2 nights = 2 000 → over by 1 000
    // (today's default cap of 5 000 would have said "saved"). Approved 7 000 → saved 0.
    trip("TRP-R1", A, EMP_A1, "CC-A1", {
      ...paid(`${M2}-10T10:00:00.000Z`, 7000), approvedCapZar: 7000, totalZar: 7000,
      bookings: [
        leg("FlySafair", "flight", 4000, 521.74, "air-domestic", 1),
        { ...leg("Protea", "hotel", 3000, 391.3, "accommodation-domestic", 4), metadata: { bee: 4, city: "CPT", checkIn: "2026-09-20", nights: 2 } },
      ],
      ...justification("approval-required", ["R04-bee"]),
      ...submission("approval-required", 2, [{ ruleId: "R04-bee", outcome: "approval-required" }], { defaultNightlyCapZar: null, seasons: [], cities: [{ city: "CPT", caps: { standard: 1000 } }] }),
    }),
    // Settled 23:30 UTC on the last day of M2 = 01:30 on the 1st of M1 in South Africa → M1.
    // Cap 35 000 → over by 3 000; approved 37 000 → exceeded by 1 000. The cancelled leg is not spend.
    trip("TRP-R2", A, EMP_A2, "CC-A2", {
      ...paid(`${lastDay(M2)}T23:30:00.000Z`, 38000), approvedCapZar: 37000, totalZar: 38000,
      bookings: [
        leg("Airlink", "flight", 20000, 0, "air-international"),
        leg("Protea", "hotel", 18000, 0, "accommodation-foreign", 4),
        leg("Kulula", "flight", 999, 130.3, "air-domestic", 1, "cancelled"),
      ],
      ...justification("over", ["R02-tier-cap"]),
    }),
    // Settled 21:59 UTC on the last day of M3 = 23:59 SA, still M3: before the period.
    trip("TRP-R3", A, EMP_A1, "CC-A1", { ...paid(`${lastDay(M3)}T21:59:00.000Z`, 1000), bookings: [leg("Early Air", "flight", 1000, 130.43, "air-domestic", 1)] }),
    // Paid then cancelled: not spend.
    trip("TRP-R4", A, EMP_A1, "CC-A1", { ...paid(`${M2}-12T10:00:00.000Z`, 5000), status: "cancelled", stage: "cancelled", bookings: [leg("Gone Air", "flight", 5000, 652.17, "air-domestic", 1)] }),
    // Submitted within policy, not yet paid.
    trip("TRP-R5", A, EMP_A1, "CC-A1", { status: "awaiting-approval", stage: "approve", bookings: [leg("Pending Air", "flight", 2500, 326.09, "air-domestic")], ...submission("within", 1, [], null) }),
    // Submitted before results were recorded, no justification: "not recorded".
    trip("TRP-R8", A, EMP_A2, "CC-A2", { status: "awaiting-approval", stage: "approve", bookings: [leg("Old Air", "flight", 1000, 130.43, "air-domestic")] }),
    // Expense claim of organisation A.
    trip("TRP-R6", A, EMP_A1, "CC-A1", { pipeline: "expense", status: "completed", bookings: [] }),
    // Organisation B: must never appear in A's report.
    trip("TRP-RB1", B, EMP_B, "CC-B1", {
      ...paid(`${M2}-15T10:00:00.000Z`, 50000), approvedCapZar: 50000, totalZar: 50000,
      bookings: [leg("Leak Air", "flight", 50000, 6521.74, "air-domestic", 1)],
      ...justification("over", ["R02-tier-cap"]),
    }),
    trip("TRP-RB2", B, EMP_B, "CC-B1", { pipeline: "expense", status: "completed", bookings: [] }),
  );
  const receipt = (id: string, tripId: string, date: string, vatZar: number, extra: object = {}) =>
    ({ id, tripId, vendor: "Shop", amountZar: vatZar * 10, vatZar, date, category: "meals", status: "matched", ...extra }) as never;
  s.receipts.push(
    receipt("RC-1", "TRP-R6", `${M2}-12`, 150),
    receipt("RC-2", "TRP-R6", `${M2}-13`, 8),
    receipt("RC-3", "TRP-R6", `${M1}-01`, 30, { resolution: "personal" }),
    receipt("RC-4", "TRP-R6", `${M4}-01`, 99),
    receipt("RC-B", "TRP-RB2", `${M2}-14`, 77),
  );
  const invoice = (receiptId: string, tripId: string, vatZar: number, sarsValid: boolean) =>
    ({ id: `VI-${receiptId}`, tripId, receiptId, amountZar: vatZar * 10, vatZar, sarsValid });
  s.vatInvoices.push(
    invoice("RC-1", "TRP-R6", 150, true),
    invoice("RC-2", "TRP-R6", 8, false),
    invoice("RC-3", "TRP-R6", 30, true),
    invoice("RC-4", "TRP-R6", 99, true),
    invoice("RC-B", "TRP-RB2", 77, true),
  );
  // Submissions (audit timestamps are real: the current month).
  for (const [tripId, orgId] of [["TRP-R1", A], ["TRP-R2", A], ["TRP-R5", A], ["TRP-R8", A], ["TRP-RB1", B]]) {
    store.appendAudit({ orgId, actorId: "x", actorKind: "human", action: "stage:plan:confirm", subjectKind: "trip", subjectId: tripId, payload: {} });
  }
  // A second confirm of the same trip is not a second submission.
  store.appendAudit({ orgId: A, actorId: "x", actorKind: "human", action: "stage:plan:confirm", subjectKind: "trip", subjectId: "TRP-R1", payload: {} });
}

/* ------------------------------ helpers ----------------------------- */

const signIn = (userId: string) => `${session.SESSION_COOKIE}=${session.createSession(userId).token}`;
const get = (query: string, cookie?: string) =>
  new Request(`http://safiri.test/api/reports/summary${query}`, { headers: cookie ? { cookie } : {} });

async function report(query: string, userId: string) {
  const response = await route.GET(get(query, signIn(userId)));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body as import("../lib/reports/summary").SummaryReport;
}

const close = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

/* ------------------------------- tests ------------------------------ */

describe("reports summary: seeded reconciliation (required sign-in)", () => {
  beforeEach(() => {
    process.env.SAFIRI_AUTH_MODE = "required";
    seedFixture();
  });

  it("reconciles every figure for organisation A, with nothing from organisation B", async () => {
    const r = await report(`?from=${M2}&to=${CUR}`, FIN_A);
    assert.equal(r.orgId, A);
    assert.deepEqual(r.dataBasis.simulated, true);
    for (const figure of [r.spend, r.compliance, r.savings, r.bbee, r.vat]) assert.equal(figure.simulated, true);
    assert.ok(r.rows.length > 0 && r.rows.every((row) => row.simulated === true));
    assert.deepEqual(r.period.months, [M2, M1, CUR]);

    // Spend: R1 (7 000, M2) + R2 (38 000, M1 by SA time). Not R3 (before), R4 (cancelled), R5 (unpaid), B.
    assert.equal(r.spend.totalZar, 45000);
    assert.equal(r.spend.tripCount, 2);
    assert.equal(r.spend.legCount, 4);
    // R4 was paid and cancelled before refunds were recorded: left out, counted.
    assert.deepEqual([r.spend.grossZar, r.spend.refundedZar, r.spend.netZar, r.spend.unattributedZar, r.spend.cancelledWithoutRefundRecord], [45000, 0, 45000, 0, 1]);
    assert.deepEqual(r.spend.byMonth, [
      // Month on month: M2 against the month before (R3, 1 000), then each against the one before.
      { month: M2, amountZar: 7000, grossZar: 7000, refundedZar: 0, tripCount: 1, legCount: 2, previousMonth: reports.addMonths(M2, -1), changeZar: 6000, changeShare: 6 },
      { month: M1, amountZar: 38000, grossZar: 38000, refundedZar: 0, tripCount: 1, legCount: 2, previousMonth: M2, changeZar: 31000, changeShare: 4.4286 },
      { month: CUR, amountZar: 0, grossZar: 0, refundedZar: 0, tripCount: 0, legCount: 0, previousMonth: M1, changeZar: -38000, changeShare: -1 },
    ]);
    assert.deepEqual(r.spend.monthOnMonth, { month: CUR, previousMonth: M1, amountZar: 0, previousAmountZar: 38000, changeZar: -38000, changeShare: -1, partialMonth: true });
    // Top lists over the same spend; R1 and R2 have one traveller each.
    assert.deepEqual(r.top.travellers.map((t) => [t.userId, t.amountZar, t.tripCount]), [[EMP_A2, 38000, 1], [EMP_A1, 7000, 1]]);
    assert.equal(r.top.routes.reduce((sum, route) => sum + route.amountZar, 0), 45000);
    assert.deepEqual(r.spend.byCostCentre.map((s) => [s.key, s.label, s.amountZar, s.tripCount, s.share]), [
      ["CC-A2", "ENG-200", 38000, 1, 0.8444],
      ["CC-A1", "SAL-100", 7000, 1, 0.1556],
    ]);
    assert.deepEqual(r.spend.byDepartment.map((s) => [s.label, s.amountZar, s.tripCount]), [["Engineering", 38000, 1], ["Sales", 7000, 1]]);
    assert.deepEqual(r.spend.bySupplier.map((s) => [s.label, s.amountZar, s.tripCount, s.legCount, s.share]), [
      ["Protea", 21000, 2, 2, 0.4667],
      ["Airlink", 20000, 1, 1, 0.4444],
      ["FlySafair", 4000, 1, 1, 0.0889],
    ]);
    for (const split of [r.spend.byMonth, r.spend.byCostCentre, r.spend.byDepartment, r.spend.bySupplier] as Array<Array<{ amountZar: number }>>) {
      assert.equal(split.reduce((sum, s) => sum + s.amountZar, 0), r.spend.totalZar, "each split adds up to the total");
    }

    // Compliance: R1 (approval-required, justified), R2 (over, justified), R5 (no stored result). Not B's submission.
    // R1 and R5 from policyAtSubmission, R2 from its justification only (older record), R8 none.
    assert.equal(r.compliance.submittedTrips, 4);
    assert.deepEqual(r.compliance.recordSource, { policyAtSubmission: 2, justificationOnly: 1, none: 1 });
    assert.deepEqual(r.compliance.byOutcome, { within: 1, "approval-required": 1, over: 1, notRecorded: 1 });
    assert.deepEqual(r.compliance.withoutOverPolicy, { count: 3, share: 0.75 });
    assert.deepEqual(r.compliance.withJustification, { count: 2, share: 0.5 });
    assert.deepEqual(r.compliance.exceptionsByRule, [{ ruleId: "R02-tier-cap", trips: 1 }, { ruleId: "R04-bee", trips: 1 }]);

    // Savings: R1 12 000 − 7 000; R2 over its 35 000 cap by 3 000. Approved: R1 0, R2 exceeded by 1 000.
    assert.deepEqual(r.savings.vsTripCap, {
      savedZar: 11000, tripsUnderCap: 1, overCapZar: 3000, tripsOverCap: 1, tripsWithoutCap: 0,
      capSource: { recordedAtSubmission: 1, currentTier: 1 }, capAmountSource: { recorded: 0, codeConstant: 2 }, recordedFrom: { capRecord: 0, ruleMessage: 1 },
    });
    assert.deepEqual(r.savings.vsHotelCap, {
      basis: "hotel-caps-recorded-at-submission", savedZar: 0, legsUnderCap: 0, overCapZar: 1000, legsOverCap: 1, legsWithoutCap: 0, legsWithoutRecord: 1,
    });
    assert.deepEqual(r.savings.vsApprovedAmount, { savedZar: 0, tripsUnderApproved: 1, exceededZar: 1000, tripsOverApproved: 1, tripsWithoutApprovedAmount: 0 });

    // B-BBEE: Airlink (20 000) has no level → share of all spend, unrated counted as not preferred, said so.
    assert.equal(r.bbee.preferredSpendShare, 0.0889);
    assert.match(r.bbee.reason!, /not recorded for 1 supplier\(s\) carrying ZAR 20000\.00 of ZAR 45000\.00.*lower bound/);
    assert.equal(r.bbee.unknownLevelShare, 0.4444);
    assert.match(r.bbee.missingField!, /metadata\.bee/);
    assert.deepEqual(r.bbee.suppliersWithoutLevel, [{ supplier: "Airlink", amountZar: 20000, legCount: 1 }]);
    assert.equal(r.bbee.preferredSpendZar, 4000);
    assert.equal(r.bbee.knownLevelSpendZar, 25000);
    assert.equal(r.bbee.unknownLevelSpendZar, 20000);
    assert.equal(r.bbee.knownLevelShare, 0.5556);
    assert.deepEqual(r.bbee.byLevel, [{ level: 1, amountZar: 4000, legCount: 1 }, { level: 4, amountZar: 21000, legCount: 2 }]);

    // VAT: bookings air-domestic 521.74 claimable, accommodation-domestic 391.30 pending finance, zero-rated/out-of-scope 0.
    assert.equal(r.vat.bookings.claimableZar, 521.74);
    assert.equal(r.vat.bookings.pendingFinanceZar, 391.3);
    assert.equal(r.vat.bookings.notClaimableZar, 0);
    assert.equal(r.vat.bookings.unclassifiedZar, 0);
    assert.deepEqual(r.vat.bookings.byCategory.map((c) => [c.category, c.inputTaxDeductible, c.vatZar, c.legCount]), [
      ["accommodation-domestic", "pending-finance", 391.3, 1],
      ["accommodation-foreign", "no", 0, 1],
      ["air-domestic", "yes", 521.74, 1],
      ["air-international", "yes", 0, 1],
    ]);
    // Expenses: RC-1 valid 150; RC-2 invalid 8; RC-3 personal 30; RC-4 outside the period; RC-B other org.
    assert.deepEqual(r.vat.expenseClaims, { basis: "receipt-date-month", claimableZar: 150, invalidInvoiceZar: 8, personalZar: 30, validInvoiceCount: 1, invalidInvoiceCount: 0 + 1 });
    close(r.vat.claimableZar, 671.74);

    const text = JSON.stringify(r);
    for (const leak of ["Leak Air", "LEAK-900", "Leakage", "TRP-RB", ADMIN_B, EMP_B, "6521.74", "50000"]) {
      assert.ok(!text.includes(leak), `organisation B data leaked: ${leak}`);
    }
  });

  it("gives the B-BBEE share when every supplier in the period has a level", async () => {
    const r = await report(`?from=${M2}&to=${M2}`, ADMIN_A);
    assert.equal(r.spend.totalZar, 7000);
    assert.equal(r.bbee.reason, null);
    assert.equal(r.bbee.missingField, null);
    assert.equal(r.bbee.preferredSpendShare, 0.5714); // FlySafair L1 4 000 of 7 000; Protea is L4.
    assert.deepEqual(r.bbee.suppliersWithoutLevel, []);
  });

  it("organisation B's administrator sees only organisation B", async () => {
    const r = await report(`?from=${M2}&to=${CUR}`, ADMIN_B);
    assert.equal(r.orgId, B);
    assert.equal(r.spend.totalZar, 50000);
    assert.deepEqual(r.spend.bySupplier.map((s) => s.label), ["Leak Air"]);
    assert.equal(r.bbee.preferredSpendShare, 1);
    assert.equal(r.compliance.submittedTrips, 1);
    assert.deepEqual(r.compliance.byOutcome, { within: 0, "approval-required": 0, over: 1, notRecorded: 0 });
    assert.equal(r.vat.expenseClaims.claimableZar, 77);
    close(r.vat.claimableZar, 6521.74 + 77);
    for (const leak of ["FlySafair", "Airlink", "Protea", "SAL-100", "ENG-200", "TRP-R1"]) assert.ok(!JSON.stringify(r).includes(leak), leak);
  });

  it("an empty period reports zeros and no B-BBEE share", async () => {
    const r = await report(`?from=${reports.addMonths(CUR, -30)}&to=${reports.addMonths(CUR, -29)}`, FIN_A);
    assert.equal(r.spend.totalZar, 0);
    assert.equal(r.compliance.submittedTrips, 0);
    assert.equal(r.compliance.withoutOverPolicy.share, null);
    assert.equal(r.bbee.preferredSpendShare, null);
    assert.equal(r.bbee.reason, "No spend in the period.");
    assert.equal(r.vat.claimableZar, 0);
  });

  it("defaults to the financial year to date on the business clock", async () => {
    const { businessNowMs } = await import("../lib/pipeline/clock");
    const fy = await import("../lib/org/financial-year");
    const now = businessNowMs();
    const month = reports.saMonth(new Date(now).toISOString())!;
    let r = await report("", FIN_A);
    assert.equal(r.period.from, `${month.slice(0, 4)}-01`, "a January financial year starts in January");
    assert.equal(r.period.to, month);
    const same = reports.buildSummary(store.db.state, A, reports.makePeriod(r.period.from, r.period.to) as never);
    assert.equal(r.spend.totalZar, same.spend.totalZar);
    // A March financial year.
    const org = store.db.state.organizations.find((o) => o.id === A)!;
    org.financialYearStartMonth = 3;
    r = await report("", FIN_A);
    assert.deepEqual({ from: r.period.from, to: r.period.to }, { from: fy.financialYearMonths(A, fy.financialYearOf(A, now))[0], to: month });
    assert.equal(r.period.from.slice(5), "03");
    assert.ok(r.period.months.length >= 1 && r.period.months.length <= 12);
  });

  it("refuses other roles, missing sessions and bad parameters", async () => {
    assert.equal((await route.GET(get(`?from=${M2}&to=${CUR}`))).status, 401);
    assert.equal((await route.GET(get(`?from=${M2}&to=${CUR}`, signIn(EMP_A1)))).status, 403);
    assert.equal((await route.GET(get(`?from=${M2}&to=${CUR}`, signIn("USR-tshabalala")))).status, 403, "a manager is not finance");
    const cookie = signIn(FIN_A);
    for (const [query, field] of [
      [`?from=${M2}`, "to"],
      [`?to=${CUR}`, "from"],
      ["?from=2026-13&to=2026-12", "from"],
      ["?from=2026-1&to=2026-12", "from"],
      ["?from=2026-01&to=2026-1x", "to"],
      ["?from=2026-12&to=2026-01", "from"],
      ["?from=2020-01&to=2026-12", "from"],
      [`?from=${M2}&to=${CUR}&format=xlsx`, "format"],
      [`?from=${M2}&to=${CUR}&orgId=${B}`, "orgId"],
      [`?from=${M2}&from=${M1}&to=${CUR}`, "from"],
    ]) {
      const response = await route.GET(get(query, cookie));
      const body = await response.json() as { field?: string };
      assert.equal(response.status, 400, query);
      assert.equal(body.field, field, query);
    }
    // In required mode actorId cannot switch identity: the session decides.
    const r = await report(`?from=${M2}&to=${CUR}&actorId=${ADMIN_B}`, FIN_A);
    assert.equal(r.orgId, A);
  });

  it("exports the same rows as CSV", async () => {
    const json = await report(`?from=${M2}&to=${CUR}`, FIN_A);
    const response = await route.GET(get(`?from=${M2}&to=${CUR}&format=csv`, signIn(FIN_A)));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type")!, /^text\/csv/);
    assert.match(response.headers.get("content-disposition")!, new RegExp(`safiri-travel-summary-${M2}-to-${CUR}-simulated\\.csv`));
    assert.equal(response.headers.get("cache-control"), "no-store");
    const lines = (await response.text()).trimEnd().split("\r\n");
    assert.equal(lines[0], "section,key,label,month,amount_zar,count,share,note,simulated");
    assert.equal(lines.length - 1, json.rows.length);
    assert.ok(lines.slice(1).every((line) => line.endsWith(",true")));
    assert.ok(lines.includes("spend,total,Total spend,,45000.00,2,,"
      + `${M2} to ${CUR}; trips,true`));
    assert.ok(lines.includes("spend-by-supplier,Protea,Protea,,21000.00,2,0.4667,legs,true"));
    assert.ok(lines.includes("vat,claimable,Claimable VAT,,671.74,,,,true"));
    assert.ok(lines.some((line) => /^bbee,preferred-spend-share,.*,4000\.00,,0\.0889,"?Supplier B-BBEE level is not recorded/.test(line)));
    assert.ok(lines.includes(`period,time-zone,Months cut at 00:00 Africa/Johannesburg (UTC+02:00),,,,,${M2} to ${CUR},true`));
    assert.ok(!lines.join("\n").includes("Leak Air"));
  });

  it("neutralises spreadsheet formulas in text cells", () => {
    const r = reports.buildSummary(store.db.state, A, reports.makePeriod(M2, CUR) as never);
    r.rows = [{ section: "spend-by-supplier", key: "=HYPERLINK(\"x\")", label: "+cmd, \"quoted\"", month: "", amountZar: -5, count: null, share: null, note: "@x", simulated: true }];
    const [, line] = reports.summaryCsv(r).trimEnd().split("\r\n");
    assert.equal(line, `spend-by-supplier,"'=HYPERLINK(""x"")","'+cmd, ""quoted""",,-5.00,,,'@x,true`);
  });
});

describe("reports summary: partial supplier levels, empty organisations, month boundaries", () => {
  beforeEach(() => {
    process.env.SAFIRI_AUTH_MODE = "required";
    seedFixture();
    // Only organisation C's data matters here.
    const s = store.db.state;
    s.organizations.push({ id: "ORG-report-c", name: "Report C", country: "ZA" } as never);
    s.costCentres.push({ id: "CC-C1", orgId: "ORG-report-c", legalEntityId: "LE", code: "OPS-300", ownerId: "USR-rep-c", budgetZarFy: 1e6, spentZarFy: 0, fiscalYear: 2026 });
    s.users.push(person("USR-rep-c", "ORG-report-c", "employee", 3, "Ops", "CC-C1"), person("USR-rep-fin-c", "ORG-report-c", "finance", 3, "Finance", "CC-C1"));
  });

  const cTrip = (id: string, settledAt: string, bookings: BookingLeg[], extra: Partial<Trip> = {}) =>
    trip(id, "ORG-report-c", "USR-rep-c", "CC-C1", { ...paid(settledAt, bookings.reduce((a, l) => a + l.amountZar, 0)), bookings, ...extra });

  it("levels on only some suppliers: share of all spend, the unrated amount stated", async () => {
    store.db.state.trips.push(
      cTrip("TRP-C1", `${M2}-05T08:00:00.000Z`, [
        leg("Rated One", "flight", 6000, 0, "air-domestic", 1),   // preferred
        leg("Rated Four", "flight", 1000, 0, "air-domestic", 4),  // rated, not preferred
        { ...leg("No Level Inn", "hotel", 3000, 0, "accommodation-domestic"), metadata: { city: "CPT", checkIn: "2026-09-20", nights: 2 } },
      ], submission("within", 3, [], { defaultNightlyCapZar: 2000, seasons: [], cities: [] })),
    );
    const r = await report(`?from=${M2}&to=${M2}`, "USR-rep-fin-c");
    assert.equal(r.spend.totalZar, 10000);
    assert.equal(r.bbee.preferredSpendShare, 0.6);
    assert.equal(r.bbee.preferredSpendZar, 6000);
    assert.equal(r.bbee.knownLevelSpendZar, 7000);
    assert.equal(r.bbee.unknownLevelSpendZar, 3000);
    assert.equal(r.bbee.unknownLevelShare, 0.3);
    assert.deepEqual(r.bbee.suppliersWithoutLevel, [{ supplier: "No Level Inn", amountZar: 3000, legCount: 1 }]);
    assert.match(r.bbee.reason!, /1 supplier\(s\) carrying ZAR 3000\.00 of ZAR 10000\.00.*not preferred.*lower bound/);
    // Hotel under the recorded default cap: 2 nights × 2 000 = 4 000 allowed, 3 000 spent.
    assert.deepEqual(r.savings.vsHotelCap, { basis: "hotel-caps-recorded-at-submission", savedZar: 1000, legsUnderCap: 1, overCapZar: 0, legsOverCap: 0, legsWithoutCap: 0, legsWithoutRecord: 0 });
    // Tier 3 at submission: 35 000 − 10 000.
    assert.equal(r.savings.vsTripCap.savedZar, 25000);
  });

  it("no supplier level at all: null, with the amount and suppliers", async () => {
    store.db.state.trips.push(cTrip("TRP-C2", `${M2}-05T08:00:00.000Z`, [leg("Unrated Air", "flight", 2000, 0, "air-domestic")]));
    const r = await report(`?from=${M2}&to=${M2}`, "USR-rep-fin-c");
    assert.equal(r.bbee.preferredSpendShare, null);
    assert.equal(r.bbee.unknownLevelShare, 1);
    assert.match(r.bbee.reason!, /No spend in the period has a supplier level/);
    assert.equal(r.savings.vsTripCap.capSource.currentTier, 1, "no record: today's tier, and said so");
    assert.equal(r.savings.vsHotelCap.legsWithoutRecord, 0);
  });

  it("a real organisation with no data gets an empty report, not an error", async () => {
    const r = await report(`?from=${M2}&to=${CUR}`, "USR-rep-fin-c");
    assert.equal(r.orgId, "ORG-report-c");
    assert.equal(r.spend.totalZar, 0);
    assert.deepEqual(r.spend.byMonth.map((m) => m.amountZar), [0, 0, 0]);
    assert.deepEqual([r.spend.byCostCentre, r.spend.byDepartment, r.spend.bySupplier], [[], [], []]);
    assert.equal(r.compliance.submittedTrips, 0);
    assert.deepEqual(r.compliance.recordSource, { policyAtSubmission: 0, justificationOnly: 0, none: 0 });
    assert.equal(r.compliance.withoutOverPolicy.share, null);
    assert.equal(r.savings.vsTripCap.savedZar, 0);
    assert.equal(r.bbee.preferredSpendShare, null);
    assert.equal(r.bbee.reason, "No spend in the period.");
    assert.equal(r.vat.claimableZar, 0);
    const csv = await route.GET(get(`?from=${M2}&to=${CUR}&format=csv`, signIn("USR-rep-fin-c")));
    assert.equal(csv.status, 200);
    assert.ok((await csv.text()).includes("spend,total,Total spend,,0.00,0,,"));
    // An organisation with no cost centre or other people at all.
    store.db.state.organizations.push({ id: "ORG-report-d", name: "Bare", country: "ZA" } as never);
    store.db.state.users.push(person("USR-rep-admin-d", "ORG-report-d", "admin", 3, "IT", "CC-none"));
    const bare = await report("", "USR-rep-admin-d");
    assert.equal(bare.orgId, "ORG-report-d");
    assert.equal(bare.spend.totalZar, 0);
  });

  it("months are cut at 00:00 Africa/Johannesburg (UTC+02:00), and the response says so", async () => {
    const boundary = reports.monthStartUtc(M1); // 22:00 UTC on the last day of M2
    assert.equal(boundary, `${lastDay(M2)}T22:00:00.000Z`);
    store.db.state.trips.push(
      cTrip("TRP-C-before", `${lastDay(M2)}T21:59:59.999Z`, [leg("Edge Air", "flight", 100, 0, "air-domestic")]),
      cTrip("TRP-C-at", boundary, [leg("Edge Air", "flight", 200, 0, "air-domestic")]),
      cTrip("TRP-C-utc-month", `${M1}-01T00:30:00.000Z`, [leg("Edge Air", "flight", 400, 0, "air-domestic")]),
    );
    const r = await report(`?from=${M2}&to=${M1}`, "USR-rep-fin-c");
    assert.equal(r.period.timeZone, "Africa/Johannesburg");
    assert.equal(r.period.utcOffset, "+02:00");
    assert.deepEqual(r.period.monthBoundaries, [
      { month: M2, startUtc: reports.monthStartUtc(M2), endUtc: boundary },
      { month: M1, startUtc: boundary, endUtc: reports.monthStartUtc(CUR) },
    ]);
    assert.match(r.period.monthBoundaries[0].startUtc, /T22:00:00\.000Z$/);
    assert.deepEqual(r.spend.byMonth.map((m) => [m.month, m.amountZar]), [[M2, 100], [M1, 600]]);
  });
});

describe("reports summary: demonstration sign-in", () => {
  beforeEach(() => {
    delete process.env.SAFIRI_AUTH_MODE;
    seedFixture();
  });

  it("takes the labelled demo role from actorId and still keeps to its organisation", async () => {
    const missing = await route.GET(get(`?from=${M2}&to=${CUR}`));
    assert.equal(missing.status, 400);
    assert.equal(((await missing.json()) as { field: string }).field, "actorId");
    assert.equal((await route.GET(get(`?from=${M2}&to=${CUR}&actorId=${EMP_A1}`))).status, 403);
    assert.equal((await route.GET(get(`?from=${M2}&to=${CUR}&actorId=USR-nobody`))).status, 403);
    const response = await route.GET(get(`?from=${M2}&to=${CUR}&actorId=${FIN_A}`));
    const r = await response.json() as import("../lib/reports/summary").SummaryReport;
    assert.equal(response.status, 200);
    assert.equal(r.orgId, A);
    assert.equal(r.spend.totalZar, 45000);
  });
});

describe("reports summary: a real scenario run, reconciled item by item against the store", () => {
  beforeEach(() => {
    delete process.env.SAFIRI_AUTH_MODE;
    seed(42);
    store.db.bootstrapped = true;
  });

  const post = (body: unknown) => new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("scenario 03 booked through the routes matches an independent recomputation", async () => {
    const fixture = scenarios.find((s) => s.id === "03")!;
    const started = await startRoute.POST(post({ prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip) }));
    const { trip } = await started.json() as { trip: Trip };
    assert.equal(started.status, 200);
    const advanced = await advanceRoute.POST(post({ opKey: "approve", actorId: "USR-tshabalala", expectedStage: trip.stage }), { params: Promise.resolve({ id: trip.id }) });
    const booked = (await advanced.json() as { trip: Trip }).trip;
    assert.equal(advanced.status, 200);
    assert.equal(booked.status, "booked");

    const response = await route.GET(get(`?actorId=USR-finance`));
    const r = await response.json() as import("../lib/reports/summary").SummaryReport;
    assert.equal(response.status, 200);
    const s = store.db.state;
    const org = s.users.find((u) => u.id === "USR-finance")!.orgId;
    assert.equal(r.orgId, org);

    // Independent recomputation from the store.
    const months = new Set(r.period.months);
    const saMonth = (iso: string) => new Date(Date.parse(iso) + 7_200_000).toISOString().slice(0, 7);
    const paidTrips = s.trips.filter((t) => t.orgId === org && (t.pipeline ?? "booking") === "booking" && t.status !== "cancelled" && t.paymentRecord && months.has(saMonth(t.paymentRecord.settledAt)));
    assert.ok(paidTrips.some((t) => t.id === booked.id));
    const legs = paidTrips.flatMap((t) => t.bookings.filter((l) => l.status !== "cancelled").map((l) => ({ trip: t, leg: l })));
    const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + Math.round(b * 100), 0)) / 100;
    assert.equal(r.spend.totalZar, sum(legs.map((x) => x.leg.amountZar)));
    assert.equal(r.spend.totalZar, sum(paidTrips.map((t) => t.paymentRecord!.chargedZar)), "legs reconcile with what was charged");
    assert.equal(r.spend.tripCount, paidTrips.length);
    assert.equal(r.spend.legCount, legs.length);
    for (const row of r.spend.bySupplier) {
      assert.equal(row.amountZar, sum(legs.filter((x) => x.leg.vendor === row.key).map((x) => x.leg.amountZar)), row.key);
    }
    assert.deepEqual(new Set(r.spend.bySupplier.map((row) => row.key)), new Set(legs.map((x) => x.leg.vendor)));
    for (const row of r.spend.byCostCentre) {
      assert.equal(row.label, s.costCentres.find((c) => c.id === row.key)!.code);
      assert.equal(row.amountZar, sum(legs.filter((x) => x.trip.costCentreId === row.key).map((x) => x.leg.amountZar)));
    }
    for (const row of r.spend.byDepartment) {
      assert.equal(row.amountZar, sum(legs.filter((x) => s.users.find((u) => u.id === x.trip.ownerId)!.department === row.key).map((x) => x.leg.amountZar)));
    }
    const deductible = (l: BookingLeg) => (l.vatCategory ? tax.VAT_RULES[l.vatCategory as keyof typeof tax.VAT_RULES]?.inputTaxDeductible : undefined);
    assert.equal(r.vat.bookings.claimableZar, sum(legs.filter((x) => deductible(x.leg) === "yes").map((x) => x.leg.vatZar)));
    assert.equal(r.vat.bookings.pendingFinanceZar, sum(legs.filter((x) => deductible(x.leg) === "pending-finance").map((x) => x.leg.vatZar)));

    // B-BBEE: preferred (Level 1–2) spend over all spend; null only when no leg has a level.
    const level = (l: BookingLeg) => (typeof l.metadata?.bee === "number" ? l.metadata.bee as number : typeof l.metadata?.bbeeLevel === "number" ? l.metadata.bbeeLevel as number : undefined);
    const unrated = legs.filter((x) => level(x.leg) === undefined);
    const preferred = sum(legs.filter((x) => (level(x.leg) ?? 99) <= 2).map((x) => x.leg.amountZar));
    if (unrated.length === legs.length) assert.equal(r.bbee.preferredSpendShare, null);
    else assert.equal(r.bbee.preferredSpendShare, Math.round((preferred / r.spend.totalZar) * 10_000) / 10_000);
    assert.equal(r.bbee.preferredSpendZar, preferred);
    assert.deepEqual(new Set(r.bbee.suppliersWithoutLevel.map((x) => x.supplier)), new Set(unrated.map((x) => x.leg.vendor)));
    assert.equal(r.bbee.unknownLevelSpendZar, sum(unrated.map((x) => x.leg.amountZar)));

    // Compliance: trips with a stage:plan:confirm audit entry in the period.
    // Submissions count in the month of their business time (payload.businessAt), as Reports does.
    const businessAt = (e: { at: string; payload?: unknown }) => ((e.payload as Record<string, unknown> | undefined)?.businessAt as string | undefined) ?? e.at;
    const submittedIds = new Set(s.auditLog.filter((e) => e.orgId === org && e.action === "stage:plan:confirm" && months.has(saMonth(businessAt(e)))).map((e) => e.subjectId));
    const submitted = s.trips.filter((t) => submittedIds.has(t.id) && (t.pipeline ?? "booking") === "booking");
    assert.equal(r.compliance.submittedTrips, submitted.length);
    assert.ok(r.compliance.submittedTrips >= 1);
    // Every submission now records its policy result, so nothing is "not recorded".
    assert.equal(r.compliance.recordSource.policyAtSubmission, submitted.filter((t) => t.policyAtSubmission).length);
    assert.equal(r.compliance.byOutcome.notRecorded, 0);
    assert.ok(booked.id && s.trips.find((t) => t.id === booked.id)!.policyAtSubmission, "scenario 03 recorded its policy result");
  });
});
