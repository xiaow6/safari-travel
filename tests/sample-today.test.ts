/**
 * Round 12 O2: under the real calendar the sample organisation is alive on
 * the day it is seeded: someone is travelling, trips depart in the next two
 * weeks and next month, approvals wait for later travel, and the travel desk
 * works on upcoming trips. Nothing is dated after the moment of seeding.
 * Memory store, no network.
 */
process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";
process.env.SAFIRI_CALENDAR = "real";
delete process.env.SAFIRI_RECEIPT_FILE_DIR;
delete process.env.DATABASE_URL;

import { strict as assert } from "node:assert";
import { after, before, it } from "node:test";

const originalFetch = globalThis.fetch;
let networkCalls = 0;
before(() => { globalThis.fetch = async () => { networkCalls += 1; throw new Error("no network in sample tests"); }; });
after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_CALENDAR;
  assert.equal(networkCalls, 0);
});

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

it("the sample is dated from today under the real calendar", async () => {
  const store = await import("../lib/db/store");
  const sample = await import("../scripts/seed-sample");
  const travelling = await import("../lib/org/travelling");
  const fulfilment = await import("../lib/org/fulfilment");
  const started = Date.now();
  const result = await sample.seedSample({ seed: 7, endMonth: sample.previousSaMonth() });
  const today = new Date(started + 2 * 3600_000).toISOString().slice(0, 10);
  assert.ok(result.today, "relative mode is the default under the real calendar");
  assert.equal(result.today!.date, today);
  assert.equal(result.today!.trips, 10);
  assert.ok(result.today!.travellingNow >= 1);

  const state = store.db.state;
  const ORG = sample.SAMPLE_ORG_ID;
  const booked = state.trips.filter((t) => t.orgId === ORG && t.pipeline !== "expense" && t.status === "booked");
  const starts = booked.map((t) => t.startDate.slice(0, 10));
  assert.ok(starts.some((d) => d < today), "some departed");
  assert.ok(starts.filter((d) => d > today && d <= addDays(today, 14)).length >= 4, "some in the next two weeks");
  assert.ok(starts.some((d) => d > addDays(today, 14)), "some later");
  const waiting = state.trips.filter((t) => t.orgId === ORG && (t.stage === "approve" || t.stage === "finance-approve") && !t.changeRequests?.length);
  assert.equal(waiting.length, 3);
  assert.ok(waiting.every((t) => t.startDate.slice(0, 10) > today), "approvals wait for later travel");

  // Nothing is later than the moment of seeding (audit entries, payments, decisions).
  const ceiling = Date.now();
  assert.ok(state.auditLog.filter((e) => e.orgId === ORG).every((e) => Date.parse(e.at) <= ceiling));
  assert.ok(booked.every((t) => Date.parse(t.paymentRecord!.settledAt) <= ceiling));

  // Who is travelling, today and over the next 30 days.
  const admin = state.users.find((u) => u.orgId === ORG && u.role === "admin")!;
  const now = travelling.whoIsTravelling(admin, { from: today, to: today, q: null, status: "all" });
  assert.ok(now.people >= 1, "someone is travelling today");
  const month = travelling.whoIsTravelling(admin, { from: today, to: addDays(today, 30), q: null, status: "all" });
  assert.ok(month.trips >= 6, `${month.trips} trips in the next 30 days`);

  // The desk works on upcoming trips: one issued, one waiting on the price; counts are of trips not departed.
  const desk = state.users.find((u) => u.orgId === ORG && u.travelDesk)!;
  const [issuedId, waitingId] = result.desk.tripIds;
  for (const id of [issuedId, waitingId]) assert.ok(state.trips.find((t) => t.id === id)!.startDate.slice(0, 10) > today, "an upcoming trip");
  const queue = fulfilment.deskQueue(desk, { state: "all" });
  const rows = new Map(queue.trips.map((row) => [row.tripId, row]));
  assert.equal(rows.get(issuedId)!.state, "issued");
  assert.equal(rows.get(waitingId)!.state, "waiting-on-approver");
  assert.equal(rows.get(issuedId)!.departed, false);
  assert.ok(queue.counts.toIssue >= 3, "upcoming trips to issue");
  assert.ok(queue.counts.departed > 0);
  assert.equal(queue.trips.filter((row) => !row.departed && row.state === "to-issue").length, queue.counts.toIssue);
  assert.equal(store.verifyAuditChain(), -1);
});
