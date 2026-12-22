/**
 * Round 5 of offers & policy: change and cancellation requests on booked
 * trips (R14, simulated), the conflict-of-interest rule for approvers,
 * approval-page data (cap numbers, cheapest in-policy alternative), the
 * stale-decision 409, and expense narratives from entered receipts.
 * In-memory store, network blocked, demo mode unless a test says otherwise.
 */
import { strict as assert } from "node:assert";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { Receipt, Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let approval: typeof import("../lib/pipeline/approval");
let policyRules: typeof import("../lib/policy/rules");
let providers: typeof import("../lib/providers");
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let loginRoute: typeof import("../app/api/auth/login/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let exportRoute: typeof import("../app/api/trips/[id]/export/route");
let startExpenseRoute: typeof import("../app/api/trips/[id]/start-expense/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Change-request tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  approval = await import("../lib/pipeline/approval");
  policyRules = await import("../lib/policy/rules");
  providers = await import("../lib/providers");
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  exportRoute = await import("../app/api/trips/[id]/export/route");
  startExpenseRoute = await import("../app/api/trips/[id]/start-expense/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  providers.setProviderClock();
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  for (const userId of ["USR-sipho", "USR-tshabalala", "USR-mandla", "USR-000011"]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

afterEach(() => {
  providers.setProviderClock();
  delete process.env.SAFIRI_AUTH_MODE;
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "no network requests");
});

const tx = <T>(fn: () => Promise<T> | T) => store.db.tx(fn);
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const userOf = (id: string) => store.db.state.users.find((u) => u.id === id)!;
const fixture = (id: string) => scenarios.find((s) => s.id === id)!;
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const auditsOf = (tripId: string, action: string) => store.db.state.auditLog.filter((entry) => entry.subjectId === tripId && entry.action === action);

async function start(id: string, seedTrip?: Record<string, unknown>): Promise<Trip> {
  const f = fixture(id);
  return tx(() => runner.startTrip(f.seedPrompt, {
    initiatorId: f.seedActorId,
    pipeline: f.pipeline,
    tripSeed: structuredClone(seedTrip ?? f.seedTrip) as Partial<Trip>,
  }));
}

const jsonRequest = (url: string, method: string, body?: unknown, cookie?: string) => new Request(`http://safiri.test${url}`, {
  method,
  headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function read(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, any> };
}

const advance = async (tripId: string, body: Record<string, unknown>, cookie?: string) =>
  read(await advanceRoute.POST(jsonRequest(`/api/trips/${tripId}/advance`, "POST", body, cookie), params(tripId)));

async function login(userId: string): Promise<string> {
  const user = userOf(userId);
  const response = await loginRoute.POST(new Request("http://safiri.test/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email, password: passwords.get(userId) }),
  }));
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

/** Scenario 03 (single approval) or 02 (dual) all the way to done. */
async function booked(id: "02" | "03" = "03"): Promise<Trip> {
  const trip = await start(id);
  assert.equal(trip.stage, "approve");
  let r = await advance(trip.id, { opKey: "approve", expectedStage: "approve" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (id === "02") {
    r = await advance(trip.id, { opKey: "finance-approve", expectedStage: "finance-approve" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  assert.equal(tripOf(trip.id).stage, "distribute");
  r = await advance(trip.id, { opKey: "finish", expectedStage: "distribute" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const done = tripOf(trip.id);
  assert.equal(done.stage, "done");
  assert.equal(done.status, "booked");
  assert.ok(done.paymentRecord);
  return done;
}

const REASON = "Client moved the review meeting by a day.";
const exportText = async (tripId: string, format: "itinerary" | "calendar") =>
  (await exportRoute.GET(new Request(`http://safiri.test/api/trips/${tripId}/export?format=${format}`), params(tripId))).text();

describe("change and cancellation requests (R14)", () => {
  it("a cancellation is approved through the trip's own route, refunds the charge and cancels every leg", async () => {
    const trip = await booked();
    const charged = trip.paymentRecord!.chargedZar;
    const approver = trip.approvalWorkflow!.steps[0].actorId;

    const short = await advance(trip.id, { opKey: "request-cancellation", expectedStage: "done", args: { reason: "no" } });
    assert.equal(short.status, 422);
    assert.equal(short.body.code, "reason_required");

    const asked = await advance(trip.id, { opKey: "request-cancellation", expectedStage: "done", args: { reason: "The client cancelled the review." } });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    let current = tripOf(trip.id);
    assert.equal(current.stage, "approve");
    assert.equal(current.status, "booked", "the trip stays booked until the change is carried out");
    assert.equal(current.approvalWorkflow!.round, 2);
    assert.equal(current.approvalWorkflow!.steps[0].actorId, approver, "same approver route");
    const request = current.changeRequests![0];
    assert.equal(request.status, "pending");
    assert.equal(request.type, "cancellation");
    assert.equal(request.legs.length, 3);
    assert.equal(request.deltaZar, -charged);
    assert.equal(auditsOf(trip.id, "trip:change:requested").length, 1);

    const again = await advance(trip.id, { opKey: "request-change", args: { reason: REASON, startDate: "2026-09-23" } });
    assert.equal(again.status, 409, "one request at a time; not an operation at approve");

    const approved = await advance(trip.id, { opKey: "approve", expectedStage: "approve", expectedApprovalRound: 2 });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    current = tripOf(trip.id);
    assert.equal(current.status, "cancelled");
    assert.equal(current.stage, "cancelled");
    assert.ok(current.bookings.every((leg) => leg.status === "cancelled"));
    assert.equal(current.totalZar, 0);
    assert.equal(current.paymentRecord!.chargedZar, 0);
    assert.deepEqual(current.paymentRecord!.adjustments!.map((a) => [a.kind, a.amountZar]), [["refund", charged]]);
    assert.match(current.paymentRecord!.adjustments![0].reference, /^RFD-/);
    assert.equal(current.changeRequests![0].status, "completed");
    assert.equal(current.changeRequests![0].result!.cancelledReferences.length, 3);
    const completed = auditsOf(trip.id, "trip:change:completed")[0];
    assert.equal(completed.payload!.simulated, true);
    assert.equal(completed.payload!.paymentDeltaZar, -charged);
    assert.equal(auditsOf(trip.id, "approval:approve:manager").length, 2, "booking and cancellation decisions");

    const itinerary = await exportText(trip.id, "itinerary");
    assert.match(itinerary, /CANCELLED/);
    assert.match(itinerary, /Simulated refund: ZAR 29\s860,00 \(RFD-/);
    assert.match(await exportText(trip.id, "calendar"), /STATUS:CANCELLED/);

    // The owner is told of the decision through the audit-driven outbox.
    assert.ok(store.db.state.notificationOutbox.some((row) => row.tripId === trip.id && row.kind === "approval-result" && row.recipientId === trip.ownerId));
  });

  it("a declined request changes nothing and the trip returns to where it was", async () => {
    const trip = await booked();
    const before = structuredClone(tripOf(trip.id));
    const asked = await advance(trip.id, { opKey: "request-change", expectedStage: "done", args: { reason: REASON, startDate: "2026-09-23", endDate: "2026-09-25" } });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    const declined = await advance(trip.id, { opKey: "decline", expectedStage: "approve", note: "Keep the original dates." });
    assert.equal(declined.status, 200, JSON.stringify(declined.body));
    const after = tripOf(trip.id);
    assert.equal(after.stage, "done");
    assert.equal(after.status, "booked");
    assert.deepEqual(after.bookings, before.bookings);
    assert.deepEqual(after.paymentRecord, before.paymentRecord);
    assert.equal(after.totalZar, before.totalZar);
    assert.equal(after.startDate, before.startDate);
    assert.equal(after.changeRequests![0].status, "declined");
    assert.equal(after.changeRequests![0].note, "Keep the original dates.");
    assert.equal(auditsOf(trip.id, "trip:change:declined").length, 1);
    assert.ok(store.db.state.notificationOutbox.some((row) => row.tripId === trip.id && row.kind === "approval-result"));
  });

  it("new dates re-date the legs, take an additional simulated charge and update dates, VAT and exports", async () => {
    const trip = structuredClone(await booked());
    const charged = trip.paymentRecord!.chargedZar;
    const hotel = trip.bookings.find((leg) => leg.kind === "hotel")!;
    const asked = await advance(trip.id, { opKey: "request-change", expectedStage: "done", args: { reason: REASON, startDate: "2026-09-23", endDate: "2026-09-26" } });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    const request = tripOf(trip.id).changeRequests![0];
    const nightly = hotel.amountZar / 2;
    assert.equal(request.proposedTotalZar - request.currentTotalZar, nightly, "one more hotel night");
    assert.equal(request.deltaZar, nightly);
    assert.equal(request.legs.find((leg) => leg.from.kind === "flight")!.to!.metadata.date, "2026-09-23T09:00:00.000Z");

    const r = await advance(trip.id, { opKey: "approve", expectedStage: "approve" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const after = tripOf(trip.id);
    assert.equal(after.stage, "done");
    assert.equal(after.status, "booked");
    assert.equal(after.startDate.slice(0, 10), "2026-09-23");
    assert.equal(after.endDate.slice(0, 10), "2026-09-26");
    assert.equal(after.totalZar, trip.totalZar + nightly);
    assert.equal(after.paymentRecord!.chargedZar, charged + nightly);
    assert.deepEqual(after.paymentRecord!.adjustments!.map((a) => [a.kind, a.amountZar]), [["charge", nightly]]);
    assert.equal(after.paymentRecord!.reference, trip.paymentRecord!.reference, "the original charge is kept");
    const newHotel = after.bookings.find((leg) => leg.kind === "hotel")!;
    assert.equal(newHotel.metadata.nights, 3);
    assert.equal(newHotel.status, "confirmed");
    assert.notEqual(newHotel.reference, hotel.reference);
    assert.ok((newHotel.vatZar ?? 0) > (hotel.vatZar ?? 0), "VAT follows the new amount");
    const outbound = after.bookings.find((leg) => leg.kind === "flight")!.metadata.segments as Array<{ date: string }>;
    assert.deepEqual(outbound.map((s) => s.date.slice(0, 10)), ["2026-09-23", "2026-09-26"]);
    assert.equal(after.policy!.totalZar, after.totalZar, "policy refreshed");
    const itinerary = await exportText(trip.id, "itinerary");
    assert.match(itinerary, /Travel dates: 2026-09-23/);
    assert.match(itinerary, /Simulated additional charge/);
    assert.match(await exportText(trip.id, "calendar"), /DTSTART;VALUE=DATE:20260923/);
  });

  it("a searched trip's new dates come from the same supplier's current offers", async () => {
    const trip = await tx(() => runner.startTrip("Fly me from Johannesburg to Cape Town on 2026-09-22, back 2026-09-24 for a client meeting", { initiatorId: "USR-sipho" }));
    assert.ok(trip.bookings.length >= 2 && trip.bookings.every((leg) => leg.kind === "ground" || leg.offerId), "legs from search offers");
    let current = tripOf(trip.id);
    for (let step = 0; step < 4 && current.stage !== "done"; step++) {
      const op = current.stage === "plan" ? "confirm-plan" : current.stage === "distribute" ? "finish" : current.stage === "self-confirm" ? "confirm-booking" : current.stage === "finance-approve" ? "finance-approve" : "approve";
      const r = await advance(trip.id, { opKey: op, expectedStage: current.stage });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      current = tripOf(trip.id);
    }
    assert.equal(current.stage, "done");
    const flights = current.bookings.filter((leg) => leg.kind === "flight");
    const asked = await advance(trip.id, { opKey: "request-change", args: { reason: REASON, startDate: "2026-09-29", endDate: "2026-10-01" } });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    const request = tripOf(trip.id).changeRequests![0];
    for (const leg of request.legs.filter((entry) => entry.from.kind === "flight")) {
      assert.equal(leg.to!.vendor, leg.from.vendor);
      assert.equal(leg.to!.metadata.flightCode, leg.from.metadata.flightCode);
      assert.notEqual(leg.to!.offerId, leg.from.offerId);
    }
    assert.deepEqual(request.legs.filter((e) => e.from.kind === "flight").map((e) => e.to!.metadata.date), ["2026-09-29", "2026-10-01"]);
    const route = tripOf(trip.id).approvalWorkflow!;
    assert.notEqual(route.kind, "self", "a self-service trip's change goes to an approver");
    const r = await advance(trip.id, { opKey: route.kind === "dual" ? "approve" : "approve", expectedStage: "approve" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (tripOf(trip.id).stage === "finance-approve") assert.equal((await advance(trip.id, { opKey: "finance-approve" })).status, 200);
    const after = tripOf(trip.id);
    assert.equal(after.stage, "done");
    assert.equal(after.totalZar, request.proposedTotalZar);
    assert.equal(after.paymentRecord!.chargedZar, current.paymentRecord!.chargedZar + request.deltaZar);
    assert.ok(after.bookings.filter((leg) => leg.kind === "flight").every((leg, i) => leg.offerId !== flights[i].offerId && leg.status === "confirmed"));
  });

  it("a different offer for one leg replaces it and refunds the difference; only offers issued to the trip", async () => {
    const trip = await tx(() => runner.startTrip("Fly me from Johannesburg to Lagos on 2026-09-22, back 2026-09-24 for a client meeting, staying at the Lagos Continental", { initiatorId: "USR-sipho" }));
    assert.equal((await advance(trip.id, { opKey: "confirm-plan", expectedStage: "plan", justification: "The client office is next to this hotel." })).status, 200);
    const cheaper = tripOf(trip.id).policy!.alternatives!.find((entry) => entry.kind === "hotel")!;
    for (let step = 0; step < 4 && tripOf(trip.id).stage !== "done"; step++) {
      const stage = tripOf(trip.id).stage!;
      const op = stage === "distribute" ? "finish" : stage === "finance-approve" ? "finance-approve" : "approve";
      assert.equal((await advance(trip.id, { opKey: op, expectedStage: stage })).status, 200);
    }
    const before = structuredClone(tripOf(trip.id));
    assert.equal(before.stage, "done");

    const unknown = await advance(trip.id, { opKey: "request-change", args: { reason: REASON, legIndex: cheaper.legIndex, offerId: "demo.ht.LOS.20260922.20260924.1.made-up.q20260915T09" } });
    assert.equal(unknown.status, 409);
    assert.equal(unknown.body.code, "offer_not_issued");
    const wrongKind = await advance(trip.id, { opKey: "request-change", args: { reason: REASON, legIndex: 0, offerId: cheaper.alternative!.offerId } });
    assert.equal(wrongKind.body.code, "offer_kind_mismatch");

    const asked = await advance(trip.id, { opKey: "request-change", args: { reason: "A cheaper hotel next to the client is fine.", legIndex: cheaper.legIndex, offerId: cheaper.alternative!.offerId } });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    assert.equal(tripOf(trip.id).changeRequests![0].deltaZar, -cheaper.alternative!.savingZar);
    assert.equal((await advance(trip.id, { opKey: "approve", expectedStage: "approve" })).status, 200);
    if (tripOf(trip.id).stage === "finance-approve") assert.equal((await advance(trip.id, { opKey: "finance-approve" })).status, 200);
    const after = tripOf(trip.id);
    assert.equal(after.stage, "done");
    assert.equal(after.bookings[cheaper.legIndex].vendor, "ibis Styles Lagos");
    assert.equal(after.bookings[cheaper.legIndex].status, "confirmed");
    assert.equal(after.totalZar, before.totalZar - cheaper.alternative!.savingZar);
    assert.equal(after.paymentRecord!.chargedZar, before.paymentRecord!.chargedZar - cheaper.alternative!.savingZar);
    assert.deepEqual(after.paymentRecord!.adjustments!.map((a) => [a.kind, a.amountZar]), [["refund", cheaper.alternative!.savingZar]]);
    assert.deepEqual(after.bookings.filter((_, i) => i !== cheaper.legIndex), before.bookings.filter((_, i) => i !== cheaper.legIndex), "other legs untouched");
  });

  it("a dual-route trip's change needs both decisions; only the owner may ask; bad input is refused", async () => {
    const trip = await booked("02");
    const sipho = trip.ownerId;
    const notOwner = await tx(() => runner.advanceTrip(trip.id, "request-cancellation", { actorId: "USR-tshabalala", args: { reason: "Not my trip but cancel it." } })).catch((e: Error) => e);
    assert.match(String(notOwner), /actor not allowed/);
    const invalid = await advance(trip.id, { opKey: "request-change", args: { reason: REASON } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "change_invalid");
    const backwards = await advance(trip.id, { opKey: "request-change", args: { reason: REASON, startDate: "2026-09-30", endDate: "2026-09-20" } });
    assert.equal(backwards.body.code, "change_invalid");
    assert.equal(tripOf(trip.id).stage, "done", "refusals leave the trip unchanged");
    assert.equal(tripOf(trip.id).changeRequests, undefined);

    assert.equal((await advance(trip.id, { opKey: "request-cancellation", args: { reason: "Visa was refused for the traveller." } })).status, 200);
    assert.equal(tripOf(trip.id).approvalWorkflow!.kind, "dual");
    assert.equal((await advance(trip.id, { opKey: "approve", expectedStage: "approve" })).status, 200);
    assert.equal(tripOf(trip.id).stage, "finance-approve");
    assert.equal(tripOf(trip.id).status, "booked", "nothing carried out after the first decision");
    assert.equal(tripOf(trip.id).changeRequests![0].status, "pending");
    assert.equal((await advance(trip.id, { opKey: "finance-approve", expectedStage: "finance-approve" })).status, 200);
    assert.equal(tripOf(trip.id).status, "cancelled");
    assert.equal(tripOf(trip.id).ownerId, sipho);
  });

  it("a cancelled booking marks its expense claim; the claim is not closed and a cancelled trip cannot start one", async () => {
    const trip = structuredClone(await booked());
    const started = await read(await startExpenseRoute.POST(jsonRequest(`/api/trips/${trip.id}/start-expense`, "POST", {}), params(trip.id)));
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const claimId = started.body.trip.id as string;
    const claimStage = tripOf(claimId).stage;
    assert.equal((await advance(trip.id, { opKey: "request-cancellation", args: { reason: "The client cancelled the review." } })).status, 200);
    assert.equal(tripOf(claimId).sourceBookingCancelled, undefined, "nothing happens before approval");
    assert.equal((await advance(trip.id, { opKey: "approve" })).status, 200);
    const claim = tripOf(claimId);
    assert.equal(claim.sourceBookingCancelled!.changeRequestId, tripOf(trip.id).changeRequests![0].id);
    assert.equal(claim.sourceBookingCancelled!.refundedZar, trip.paymentRecord!.chargedZar);
    assert.equal(claim.stage, claimStage, "the claim keeps its stage");
    assert.equal(auditsOf(claimId, "expense:source-booking-cancelled").length, 1);
    const again = await read(await startExpenseRoute.POST(jsonRequest(`/api/trips/${trip.id}/start-expense`, "POST", {}), params(trip.id)));
    assert.equal(again.status, 409);
  });
});

describe("stale decisions", () => {
  it("a second tab's decision on a declined trip answers 409 stale_action with who decided", async () => {
    const trip = await start("03");
    assert.equal((await advance(trip.id, { opKey: "decline", expectedStage: "approve", note: "Too many travellers." })).status, 200);
    const stale = await advance(trip.id, { opKey: "approve", expectedStage: "approve" });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "stale_action");
    assert.equal(stale.body.stage, tripOf(trip.id).stage);
    assert.equal(stale.body.decision.decision, "decline");
    assert.equal(stale.body.decision.approverId, "USR-tshabalala");
    assert.equal(stale.body.decision.approverName, "Lerato Tshabalala");
    assert.equal(stale.body.decision.note, "Too many travellers.");
    assert.match(stale.body.error, /declined by Lerato Tshabalala/);
  });

  it("with real sign-in the stale answer comes before the access refusal, for people who can see the trip only", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const trip = await start("03");
    const lerato = await login("USR-tshabalala");
    assert.equal((await advance(trip.id, { opKey: "decline", expectedStage: "approve" }, lerato)).status, 200);
    // The owner cannot decide, but sees why the page is out of date.
    const owner = await login("USR-sipho");
    const stale = await advance(trip.id, { opKey: "approve", expectedStage: "approve" }, owner);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "stale_action");
    assert.equal(stale.body.decision.approverName, "Lerato Tshabalala");
    // Without a stale snapshot the access refusal is unchanged.
    const other = await start("03");
    const noAccess = await advance(other.id, { opKey: "approve", expectedStage: "approve" }, owner);
    assert.equal(noAccess.status, 403);
    // Someone who cannot see the trip still gets 404.
    const outsider = await login("USR-mandla");
    assert.equal((await advance(trip.id, { opKey: "approve", expectedStage: "approve" }, outsider)).status, 404);
  });
});

describe("conflict of interest", () => {
  it("auto-fill does not pick the approver for the guided five-person trip", async () => {
    const trip = await start("03");
    const approver = trip.approvalWorkflow!.steps[0].actorId;
    assert.equal(approver, "USR-tshabalala");
    assert.equal(trip.travellerIds.length, 5);
    assert.ok(!trip.travellerIds.includes(approver));
    assert.equal(trip.approvalWorkflow!.steps[0].conflict, undefined);
  });

  it("an approver who travels is replaced by their manager or the finance approver, with an audit entry", async () => {
    const seedTrip = structuredClone(fixture("03").seedTrip!) as Record<string, unknown>;
    seedTrip.travellerIds = ["USR-sipho", "USR-tshabalala", "USR-000011", "USR-000014", "USR-000016"];
    const trip = await start("03", seedTrip);
    const step = trip.approvalWorkflow!.steps[0];
    assert.notEqual(step.actorId, "USR-tshabalala");
    assert.ok(!trip.travellerIds.includes(step.actorId));
    assert.deepEqual(step.conflict && { ...step.conflict }, { originalActorId: "USR-tshabalala", reason: "traveller", via: step.conflict!.via });
    assert.ok(["manager", "finance-approver"].includes(step.conflict!.via));
    const audit = auditsOf(trip.id, "approval:route:conflict-rerouted")[0];
    assert.equal(audit.payload!.fromApproverId, "USR-tshabalala");
    assert.equal(audit.payload!.toApproverId, step.actorId);
    assert.equal(audit.payload!.reason, "traveller");
  });

  it("travel companions are colleagues who do not approve for the owner, approvers only when nobody else is left", () => {
    const sipho = userOf("USR-sipho");
    const four = approval.travelCompanions(sipho, 4);
    assert.equal(four.length, 4);
    assert.ok(!four.includes("USR-tshabalala"));
    assert.ok(four.every((id) => userOf(id).department === sipho.department && userOf(id).orgId === sipho.orgId && !userOf(id).deactivatedAt));
  });
});

describe("approval page data", () => {
  it("cap numbers are stored on trip.policy and policyAtSubmission", async () => {
    const trip = await start("02");
    const tier = userOf(trip.ownerId).tier;
    for (const cap of [tripOf(trip.id).policy!.cap, tripOf(trip.id).policyAtSubmission!.cap!]) {
      assert.equal(cap.tier, tier);
      assert.equal(cap.capZar, policyRules.TIER_CAP_ZAR[tier]);
      assert.equal(cap.totalZar, trip.totalZar);
      assert.equal(cap.differenceZar, cap.capZar! - cap.totalZar);
      assert.ok(cap.differenceZar! < 0, "scenario 02 is over its cap");
    }
  });

  it("over-policy fixture legs are listed without an alternative", async () => {
    const fixtureTrip = await start("02");
    const listed = tripOf(fixtureTrip.id).policyAtSubmission!.alternatives!;
    assert.ok(listed.length > 0);
    assert.ok(listed.every((entry) => entry.alternative === null && entry.outcome !== "within"));
    assert.deepEqual(tripOf(fixtureTrip.id).policy!.alternatives, listed);
  });

  it("a searched leg gets the cheapest in-policy offer of the same search; none when that search has none", async () => {
    const trip = await tx(() => runner.startTrip("Fly me from Johannesburg to Lagos on 2026-09-22, back 2026-09-24 for a client meeting, staying at the Lagos Continental", { initiatorId: "USR-sipho" }));
    if (tripOf(trip.id).stage === "plan") {
      const r = await advance(trip.id, { opKey: "confirm-plan", expectedStage: "plan", justification: "The client office is next to this hotel." });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    const current = tripOf(trip.id);
    assert.equal(current.stage, "approve");
    const alternatives = current.policy!.alternatives!;
    const hotel = alternatives.find((entry) => entry.kind === "hotel");
    assert.ok(hotel, JSON.stringify(alternatives));
    assert.equal(hotel!.vendor, "Lagos Continental");
    assert.equal(hotel!.alternative!.vendor, "ibis Styles Lagos");
    assert.equal(hotel!.alternative!.amountZar, 3_860);
    assert.equal(hotel!.alternative!.savingZar, hotel!.amountZar - 3_860);
    const search = await providers.getInventoryProvider().searchOf!(current.bookings[hotel!.legIndex].offerId!);
    assert.ok(search!.some((found) => found.offer.offerId === hotel!.alternative!.offerId), "from the same search");
    assert.deepEqual(current.policyAtSubmission!.alternatives, alternatives);

    // A business-class search has only business-class fares: nothing in policy to offer.
    const biz = await tx(() => runner.startTrip("Fly me from Johannesburg to Cape Town business class on 2026-09-22, back 2026-09-24 for a client meeting", { initiatorId: "USR-000011" }));
    assert.equal((await advance(biz.id, { opKey: "confirm-plan", expectedStage: "plan", justification: "Board pack needs to be finished on the flight." })).status, 200);
    const flights = tripOf(biz.id).policy!.alternatives!.filter((entry) => entry.kind === "flight");
    assert.ok(flights.length > 0);
    assert.ok(flights.every((entry) => entry.outcome === "over" && entry.alternative === null));
  });
});

describe("expense narratives", () => {
  it("a claim with entered receipts describes them; sample claims keep the sample copy", async () => {
    const trip = await booked();
    const started = await read(await startExpenseRoute.POST(jsonRequest(`/api/trips/${trip.id}/start-expense`, "POST", {}), params(trip.id)));
    const claim = tripOf(started.body.trip.id);
    const latest = (t: Trip) => t.stageOutputs!.filter((o) => o.stage === t.stage).at(-1)!.dsl;
    assert.match(latest(claim), /sample receipts matched/);

    store.db.state.receipts = store.db.state.receipts.filter((r) => r.tripId !== claim.id);
    await tx(() => runner.refreshExpenseNarrative(claim, claim.ownerId));
    assert.match(latest(claim), /No receipts on this claim yet/);

    const receipt: Receipt = { id: "RCP-manual-1", tripId: claim.id, vendor: "Uber", amountZar: 230, vatZar: 30, date: "2026-09-22", category: "ground", status: "matched", source: "manual" };
    store.db.state.receipts.push(receipt, { ...receipt, id: "RCP-manual-2", vendor: "Radisson Red", amountZar: 2_300, vatZar: 300, category: "hotel" });
    assert.equal(await tx(() => runner.refreshExpenseNarrative(claim, claim.ownerId)), true);
    const text = latest(claim);
    assert.match(text, /2 receipts on this claim \(Uber, Radisson Red\)/);
    assert.match(text, /R 2\s530,00 in total with R 330,00 VAT; 2 ready, 0 need review/);
    assert.doesNotMatch(text, /sample/i);
  });
});
