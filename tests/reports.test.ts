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

function seedFixture() {
  seed(42);
  store.db.bootstrapped = true;
  CUR = reports.saMonth(new Date().toISOString())!;
  M2 = reports.addMonths(CUR, -2);
  M1 = reports.addMonths(CUR, -1);
  const M3 = reports.addMonths(CUR, -3);
  const M4 = reports.addMonths(CUR, -4);
  const s = store.db.state;
  s.organizations.push({ id: A, name: "Report A", country: "ZA" } as never, { id: B, name: "Report B", country: "KE" } as never);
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
    // In period (M2). Cap 12 000 → saved 5 000; approved 7 000 → saved 0.
    trip("TRP-R1", A, EMP_A1, "CC-A1", {
      ...paid(`${M2}-10T10:00:00.000Z`, 7000), approvedCapZar: 7000, totalZar: 7000,
      bookings: [leg("FlySafair", "flight", 4000, 521.74, "air-domestic", 1), leg("Protea", "hotel", 3000, 391.3, "accommodation-domestic", 4)],
      ...justification("approval-required", ["R04-bee"]),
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
    // Submitted, not yet paid, no stored policy result.
    trip("TRP-R5", A, EMP_A1, "CC-A1", { status: "awaiting-approval", stage: "approve", bookings: [leg("Pending Air", "flight", 2500, 326.09, "air-domestic")] }),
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
  for (const [tripId, orgId] of [["TRP-R1", A], ["TRP-R2", A], ["TRP-R5", A], ["TRP-RB1", B]]) {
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
    assert.deepEqual(r.spend.byMonth, [
      { month: M2, amountZar: 7000, tripCount: 1, legCount: 2 },
      { month: M1, amountZar: 38000, tripCount: 1, legCount: 2 },
      { month: CUR, amountZar: 0, tripCount: 0, legCount: 0 },
    ]);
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
    for (const split of [r.spend.byMonth, r.spend.byCostCentre, r.spend.byDepartment, r.spend.bySupplier]) {
      assert.equal(split.reduce((sum, s) => sum + s.amountZar, 0), r.spend.totalZar, "each split adds up to the total");
    }

    // Compliance: R1 (approval-required, justified), R2 (over, justified), R5 (no stored result). Not B's submission.
    assert.equal(r.compliance.submittedTrips, 3);
    assert.deepEqual(r.compliance.byOutcome, { within: 0, "approval-required": 1, over: 1, notRecorded: 1 });
    assert.deepEqual(r.compliance.withoutOverPolicy, { count: 2, share: 0.6667 });
    assert.deepEqual(r.compliance.withJustification, { count: 2, share: 0.6667 });
    assert.deepEqual(r.compliance.exceptionsByRule, [{ ruleId: "R02-tier-cap", trips: 1 }, { ruleId: "R04-bee", trips: 1 }]);

    // Savings: R1 12 000 − 7 000; R2 over its 35 000 cap by 3 000. Approved: R1 0, R2 exceeded by 1 000.
    assert.deepEqual(r.savings.vsTripCap, { savedZar: 5000, tripsUnderCap: 1, overCapZar: 3000, tripsOverCap: 1, tripsWithoutCap: 0 });
    assert.deepEqual(r.savings.vsApprovedAmount, { savedZar: 0, tripsUnderApproved: 1, exceededZar: 1000, tripsOverApproved: 1, tripsWithoutApprovedAmount: 0 });

    // B-BBEE: Airlink (20 000) has no level → null with the reason and the supplier named.
    assert.equal(r.bbee.preferredSpendShare, null);
    assert.match(r.bbee.reason!, /not recorded for 1 supplier\(s\) carrying ZAR 20000\.00 of ZAR 45000\.00/);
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

  it("defaults to the twelve months ending this month", async () => {
    const r = await report("", FIN_A);
    assert.equal(r.period.to, CUR);
    assert.equal(r.period.months.length, 12);
    assert.equal(r.spend.totalZar, 45000 + 1000); // R3 (M3) is inside twelve months.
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
    assert.ok(lines.some((line) => line.startsWith("bbee,preferred-spend-share,") && line.includes(",45000.00") === false && /,4000\.00,,,"?Supplier B-BBEE level is not recorded/.test(line)));
    assert.ok(!lines.join("\n").includes("Leak Air"));
  });

  it("neutralises spreadsheet formulas in text cells", () => {
    const r = reports.buildSummary(store.db.state, A, reports.makePeriod(M2, CUR) as never);
    r.rows = [{ section: "spend-by-supplier", key: "=HYPERLINK(\"x\")", label: "+cmd, \"quoted\"", month: "", amountZar: -5, count: null, share: null, note: "@x", simulated: true }];
    const [, line] = reports.summaryCsv(r).trimEnd().split("\r\n");
    assert.equal(line, `spend-by-supplier,"'=HYPERLINK(""x"")","'+cmd, ""quoted""",,-5.00,,,'@x,true`);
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

    // The scenario legs carry no supplier B-BBEE level: the headline is null, never invented.
    const unrated = legs.filter((x) => x.leg.metadata?.bee === undefined && x.leg.metadata?.bbeeLevel === undefined);
    assert.ok(unrated.length > 0);
    assert.equal(r.bbee.preferredSpendShare, null);
    assert.deepEqual(new Set(r.bbee.suppliersWithoutLevel.map((x) => x.supplier)), new Set(unrated.map((x) => x.leg.vendor)));
    assert.equal(r.bbee.unknownLevelSpendZar, sum(unrated.map((x) => x.leg.amountZar)));

    // Compliance: trips with a stage:plan:confirm audit entry in the period.
    const submittedIds = new Set(s.auditLog.filter((e) => e.orgId === org && e.action === "stage:plan:confirm" && months.has(saMonth(e.at))).map((e) => e.subjectId));
    const submitted = s.trips.filter((t) => submittedIds.has(t.id) && (t.pipeline ?? "booking") === "booking");
    assert.equal(r.compliance.submittedTrips, submitted.length);
    assert.ok(r.compliance.submittedTrips >= 1);
  });
});
