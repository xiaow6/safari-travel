/**
 * Round 11 Y1: the budget a trip is judged against is the computed figure
 * (lib/policy/budget.ts budgetPosition): settled payments less refunds, as
 * Reports and the admin Cost centres page count them, plus approved trips
 * that are not paid yet. The stored CostCentre.spentZarFy is never read.
 * Memory store, demo mode, no network.
 */
process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";

import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import type { CostCentre, Trip } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let budget: typeof import("../lib/policy/budget");
let policyTrip: typeof import("../lib/policy/trip");
let fy: typeof import("../lib/org/financial-year");

const originalFetch = globalThis.fetch;
let networkCalls = 0;

before(async () => {
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("no network in budget tests"); };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  budget = await import("../lib/policy/budget");
  policyTrip = await import("../lib/policy/trip");
  fy = await import("../lib/org/financial-year");
});

after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(networkCalls, 0);
});

beforeEach(() => {
  delete process.env.SAFIRI_AUTH_MODE;
  seed(42);
  store.db.bootstrapped = true;
});

const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const centreOf = (trip: Trip) => store.db.state.costCentres.find((c) => c.id === trip.costCentreId)!;

async function start(id: string): Promise<Trip> {
  const f = scenarios.find((s) => s.id === id)!;
  return store.db.tx(() => runner.startTrip(f.seedPrompt, { initiatorId: f.seedActorId, pipeline: f.pipeline, tripSeed: structuredClone(f.seedTrip) as Partial<Trip> }));
}
const advance = (id: string, opKey: string, actorId?: string) => store.db.tx(() => runner.advanceTrip(id, opKey, actorId ? { actorId } : {}));

describe("round 11 Y1: budget position", () => {
  it("ignores the stored spentZarFy and equals the computed spend before anything is paid", async () => {
    const trip = await start("03");
    const centre = centreOf(trip);
    centre.spentZarFy = 987_654; // a stale stored figure
    const position = budget.budgetPosition(centre);
    assert.equal(position.spentZar, fy.costCentreSpend(centre).spentZar);
    assert.equal(position.committedZar, 0, "a trip waiting for approval is not committed");
    assert.equal(position.remainingZar, centre.budgetZarFy - position.spentZar);
    assert.equal(policyTrip.policyContextFor(trip.ownerId, trip.costCentreId, trip)!.budgetRemainingZar, position.remainingZar);
  });

  it("an approved trip is committed until paid, then counted as spend; scenario 03 total unchanged", async () => {
    const trip = await start("03");
    const centre = centreOf(trip);
    const before = budget.budgetPosition(centre);
    // A copy of the trip standing between approval and payment.
    const approved = structuredClone(tripOf(trip.id));
    approved.id = "TRIP-committed-probe";
    approved.stage = "book";
    store.db.state.trips.push(approved);
    const committed = budget.budgetPosition(centre);
    assert.equal(committed.committedZar, before.committedZar + approved.totalZar);
    assert.deepEqual(committed.committedTripIds, [...before.committedTripIds, approved.id]);
    assert.equal(committed.remainingZar, before.remainingZar - approved.totalZar);
    assert.equal(budget.budgetPosition(centre, { excludeTripId: approved.id }).remainingZar, before.remainingZar, "a trip is not counted against itself");
    store.db.state.trips.splice(store.db.state.trips.indexOf(approved), 1);

    await advance(trip.id, "approve");
    const paid = tripOf(trip.id);
    assert.equal(paid.stage, "done");
    assert.equal(paid.totalZar, 29_860);
    assert.ok(paid.paymentRecord);
    const after = budget.budgetPosition(centre);
    assert.equal(after.committedZar, before.committedZar, "paid trips are no longer committed");
    assert.equal(after.spentZar, fy.costCentreSpend(centre).spentZar);
    assert.equal(after.spentZar, before.spentZar + 29_860, "the payment counts as spend in this financial year");
    assert.equal(after.remainingZar, centre.budgetZarFy - after.spentZar - after.committedZar);
  });

  it("the policy check holds a trip that the remaining budget cannot cover", async () => {
    const trip = await start("03");
    const centre: CostCentre = centreOf(trip);
    centre.spentZarFy = 0; // stored figure says plenty left
    centre.budgetZarFy = fy.costCentreSpend(centre).spentZar + 10_000; // computed: only R 10 000 left
    const evaluation = policyTrip.evaluateTripPolicy(tripOf(trip.id))!;
    const rule = evaluation.results.find((r) => r.ruleId === "R01-budget")!;
    assert.equal(rule.outcome, "over");
    assert.match(rule.message, /remaining budget of R\s?10[\s,]?000/);
  });
});
