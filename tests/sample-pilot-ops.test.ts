/**
 * Round 11 X2 (and X1 on the sample): the sample organisation has named cost
 * centres, reference rates for the currencies of its receipts, a travel desk
 * with one trip fully issued and one waiting on a price decision, feedback
 * notes; and its cost centre spend agrees with Reports. Memory store, no network.
 */
process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";
delete process.env.SAFIRI_RECEIPT_FILE_DIR;
delete process.env.DATABASE_URL;

import { strict as assert } from "node:assert";
import { after, before, it } from "node:test";

const originalFetch = globalThis.fetch;
let networkCalls = 0;

before(() => {
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("no network in sample tests"); };
});
after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0);
});

it("the sample organisation shows the pilot operations, and its budgets agree with Reports", async () => {
  const store = await import("../lib/db/store");
  const sample = await import("../scripts/seed-sample");
  const centres = await import("../lib/org/cost-centres");
  const reports = await import("../lib/reports/summary");
  const result = await sample.seedSample({ seed: 7, endMonth: "2026-11" });
  const state = store.db.state;
  const ORG = sample.SAMPLE_ORG_ID;

  // Cost centre names.
  const listed = centres.listCostCentres(ORG);
  assert.equal(listed.length, 5);
  assert.ok(listed.every((c) => typeof c.name === "string" && c.name.length > 3), JSON.stringify(listed.map((c) => [c.code, c.name])));

  // Budgets: spend is settled payments less refunds in the financial year, the same as Reports.
  const year = listed[0].fiscalYear;
  assert.ok(listed.every((c) => c.fiscalYear === year));
  const period = reports.makePeriod(`${year}-01`, `${year}-12`) as import("../lib/reports/summary").ReportPeriod;
  const summary = reports.buildSummary(state, ORG, period);
  for (const centre of listed) {
    const row = summary.spend.byCostCentre.find((split) => split.key === centre.id);
    assert.equal(centre.spentZarFy, row?.amountZar ?? 0, centre.code);
  }
  const total = listed.reduce((sum, c) => sum + Math.round(c.spentZarFy * 100), 0);
  assert.equal(total, Math.round(summary.spend.totalZar * 100), "cost centres add up to the Reports total");
  assert.ok(total > 0, "spend is no longer R 0");
  assert.ok(listed.some((c) => c.utilisation !== null && c.utilisation > 0));

  // Reference rates for every foreign currency a receipt uses, and those receipts use them.
  const org = state.organizations.find((o) => o.id === ORG)!;
  const rateCurrencies = new Set((org.referenceRates?.rates ?? []).map((rate) => rate.currency));
  const sampleTrips = new Set(state.trips.filter((t) => t.orgId === ORG).map((t) => t.id));
  const foreign = state.receipts.filter((receipt) => sampleTrips.has(receipt.tripId) && receipt.currency !== "ZAR");
  assert.ok(foreign.length >= 1, "at least one receipt abroad");
  for (const receipt of foreign) {
    assert.ok(rateCurrencies.has(receipt.currency!), receipt.currency);
    assert.equal(receipt.fx?.source, "table");
  }

  // One travel-desk person; one trip issued in full, one waiting on a price decision.
  const desk = state.users.filter((u) => u.orgId === ORG && u.travelDesk);
  assert.equal(desk.length, 1);
  assert.deepEqual([result.desk.issued, result.desk.waiting], [1, 1]);
  const [issuedId, waitingId] = result.desk.tripIds;
  const issued = state.trips.find((t) => t.id === issuedId)!;
  assert.ok(issued.fulfilment?.completedAt);
  assert.ok(issued.fulfilment!.items.every((item) => item.status === "issued" && item.supplierReference));
  assert.ok(issued.fulfilment!.items.some((item) => item.file), "the flight's e-ticket");
  const waiting = state.trips.find((t) => t.id === waitingId)!;
  const review = waiting.fulfilment!.items.find((item) => item.priceReview)!.priceReview!;
  assert.equal(review.state, "pending");
  assert.ok(state.users.find((u) => u.id === review.approverId && !u.deactivatedAt), "an active approver decides it");
  assert.ok(state.notificationOutbox.some((row) => (row.kind as string) === "tickets-issued" && row.tripId === issuedId));
  assert.ok(state.notificationOutbox.some((row) => (row.kind as string) === "price-review" && row.recipientId === review.approverId));

  // Feedback notes, one handled.
  assert.equal(org.feedback?.length, 3);
  assert.equal(org.feedback!.filter((note) => note.handledAt).length, 1);
  assert.equal(store.verifyAuditChain(), -1);
});
