/**
 * Demo regression suite: exercises real route handlers with Request/Response.
 * No dev server, browser, .env loading, or external API calls are needed.
 * Persistence checks run in fresh Node processes against a temporary file.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Trip } from "../lib/db/schema";

const execFileAsync = promisify(execFile);
let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let clarifyRoute: typeof import("../app/api/trips/[id]/clarify/route");
let tripRoute: typeof import("../app/api/trips/[id]/route");
let expenseRoute: typeof import("../app/api/trips/[id]/start-expense/route");
let resolveRoute: typeof import("../app/api/expenses/resolve/route");
let reviewRoute: typeof import("../app/api/expenses/review/route");
let temporaryDirectory: string;
const originalFetch = globalThis.fetch;
let networkCalls = 0;
let modelCalls = 0;
let restoreModelChat = () => {};

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  // A deliberately fake credential catches paths that accidentally enable
  // model requests merely because an environment variable is populated.
  process.env.ZHIPU_API_KEY = "test-credential-that-must-not-be-used";
  process.env.ZHIPU_BASE_URL = "http://127.0.0.1:1/";
  temporaryDirectory = await mkdtemp(join(tmpdir(), "safiri-demo-test-"));
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Demo regression attempted a network request");
  };
  const { GLMClient } = await import("../lib/llm/glm");
  const originalChat = GLMClient.prototype.chat;
  GLMClient.prototype.chat = async () => {
    modelCalls += 1;
    throw new Error("Demo regression attempted to call a model");
  };
  restoreModelChat = () => { GLMClient.prototype.chat = originalChat; };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  clarifyRoute = await import("../app/api/trips/[id]/clarify/route");
  tripRoute = await import("../app/api/trips/[id]/route");
  expenseRoute = await import("../app/api/trips/[id]/start-expense/route");
  resolveRoute = await import("../app/api/expenses/resolve/route");
  reviewRoute = await import("../app/api/expenses/review/route");
});

beforeEach(() => seed(42));

after(async () => {
  globalThis.fetch = originalFetch;
  restoreModelChat();
  await rm(temporaryDirectory, { recursive: true, force: true });
  assert.equal(networkCalls, 0, "Demo mode must make zero network requests");
  assert.equal(modelCalls, 0, "Demo workflows must never enter the model client");
});

function request(body: unknown): Request {
  return new Request("http://safiri.test/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** Keep dates, prices, references and prose; exclude only execution metadata. */
function businessValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(businessValue);
  if (value && typeof value === "object") {
    const operational = new Set([
      "at", "createdAt", "updatedAt", "ranAt", "decidedAt", "settledAt",
      "deliveredAt", "heldUntil", "durationMs", "ms",
    ]);
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !operational.has(key))
      .map(([key, item]) => [key, businessValue(item)]));
  }
  return value;
}

async function tripResponse(response: Response): Promise<Trip> {
  const body = await response.json() as { trip?: Trip; error?: string };
  assert.equal(response.status, 200, body.error ?? JSON.stringify(body));
  assert.ok(body.trip, "route returns the persisted trip");
  return body.trip;
}

async function startScenario(id: string): Promise<Trip> {
  const fixture = scenarios.find((s) => s.id === id);
  assert.ok(fixture, `scenario ${id} exists`);
  return tripResponse(await startRoute.POST(request({
    prompt: fixture.seedPrompt,
    actorId: fixture.seedActorId,
    pipeline: fixture.pipeline,
    tripSeed: structuredClone(fixture.seedTrip),
  })));
}

async function advance(trip: Trip, opKey: string, actorId = "USR-sipho"): Promise<Trip> {
  return tripResponse(await advanceRoute.POST(request({ opKey, actorId }), params(trip.id)));
}

/**
 * A typed request waits at plan for its traveller (round 10 R1): check it
 * stopped there with a prepared cart, then submit it as the owner would.
 */
async function submitTyped(trip: Trip, justification?: string): Promise<Trip> {
  assert.equal(trip.stage, "plan", "a typed request is not submitted by Safiri");
  assert.equal(trip.reviewBeforeSubmit, true);
  assert.ok(trip.bookings.length > 0, "the cart is prepared for review");
  assert.equal(trip.approvals.length, 0);
  trip = await nameUnnamed(trip);
  return tripResponse(await advanceRoute.POST(request({ opKey: "confirm-plan", actorId: trip.ownerId, expectedStage: "plan", ...(justification ? { justification } : {}) }), params(trip.id)));
}

/**
 * "for 5 travellers" with nobody named leaves seats to be named (round 12
 * Z2); name them from the owner's department with the form operation.
 */
async function nameUnnamed(trip: Trip): Promise<Trip> {
  const open = trip.unnamedTravellers ?? 0;
  if (open === 0) return trip;
  const owner = store.db.state.users.find((u) => u.id === trip.ownerId)!;
  const colleagues = store.db.state.users
    .filter((u) => u.orgId === owner.orgId && u.department === owner.department && !u.deactivatedAt && !trip.travellerIds.includes(u.id) && /^USR-\d+$/.test(u.id))
    .slice(0, open);
  assert.equal(colleagues.length, open, "enough colleagues to name");
  const named = await tripResponse(await advanceRoute.POST(request({
    opKey: "update-brief", actorId: trip.ownerId, expectedStage: "plan",
    args: { travellerIds: [...trip.travellerIds, ...colleagues.map((u) => u.id)], unnamedTravellers: 0 },
  }), params(trip.id)));
  assert.equal(named.unnamedTravellers, undefined);
  return named;
}

/**
 * Scenario 06 under the expense rules: besides Truth Coffee (decided by the
 * resolve stage's own choice) the queue holds the second R 84 Uber ride
 * (possible duplicate) and Spar groceries (looks personal). Finance decides
 * them here; `decisions` maps vendor → action, default approve.
 */
async function decideQueuedReceipts(trip: Trip, decisions: Record<string, "approve" | "reject"> = {}, except = "Truth Coffee") {
  const open = store.db.state.receipts.filter((r) => r.tripId === trip.id && r.status === "flag" && r.vendor !== except);
  assert.deepEqual(open.map((r) => r.vendor), ["Uber · office → airport", "Spar groceries (snacks)"], "scenario 06 exception queue");
  for (const receipt of open) {
    const response = await reviewRoute.POST(request({ receiptId: receipt.id, action: decisions[receipt.vendor] ?? "approve", actorId: "USR-finance" }));
    assert.equal(response.status, 200, await response.clone().text());
  }
}

function assertNotBooked(trip: Trip) {
  assert.equal(trip.paymentRecord, undefined, "an unfinished approval cannot create a payment");
  assert.ok(trip.bookings.every((booking) => !booking.reference && booking.status !== "confirmed"),
    "an unfinished approval cannot reserve or confirm inventory");
  assert.equal(store.db.state.auditLog.filter((entry) => entry.subjectId === trip.id && entry.action === "payment:paid").length, 0);
}

async function completeApproval(trip: Trip, singleApprover?: string): Promise<Trip> {
  if (trip.stage === "self-confirm") return advance(trip, "confirm-booking", trip.ownerId);
  trip = await advance(trip, "approve", singleApprover ?? trip.approvalWorkflow?.steps.find((step) => step.key === "approve")?.actorId ?? "USR-tshabalala");
  if (trip.stage === "finance-approve") {
    assertNotBooked(trip);
    trip = await advance(trip, "finance-approve", "USR-mandla");
  }
  return trip;
}

async function rejectAdvance(trip: Trip, body: Record<string, unknown>, status: number) {
  const before = structuredClone(store.db.state.trips.find((item) => item.id === trip.id));
  const response = await advanceRoute.POST(request(body), params(trip.id));
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  assert.deepEqual(store.db.state.trips.find((item) => item.id === trip.id), before,
    "a rejected transition leaves the workflow, approval history and payment untouched");
}

function assertStageOutputs(trip: Trip) {
  assert.ok(trip.stageOutputs?.length, "stage explanations were produced");
  for (const output of trip.stageOutputs) {
    assert.equal(output.contractOk, true, `${output.stage} satisfies its interactive contract`);
    assert.doesNotMatch(output.dsl, /\(deterministic |missingTags=|Data slots|Voice \+ format rules/);
  }
  assert.equal(store.verifyAuditChain(), -1, "audit chain remains valid");
}

function assertFlightMetadata(trip: Trip): Array<Record<string, unknown>> {
  const segments: Array<Record<string, unknown>> = [];
  for (const leg of trip.bookings.filter((b) => b.kind === "flight")) {
    assert.equal("ticketNumber" in leg, false, "demo reservations do not fabricate issued tickets");
    assert.equal("ticketNumber" in leg.metadata, false);
    const flightSegments = Array.isArray(leg.metadata.segments)
      ? leg.metadata.segments as Array<Record<string, unknown>>
      : [leg.metadata];
    if (leg.metadata.roundTrip) assert.equal(flightSegments.length, 2, "a return fare describes both directions");
    for (const segment of flightSegments) {
      assert.equal(typeof segment.flightCode, "string");
      assert.ok((segment.flightCode as string).length > 0);
      assert.match(String(segment.from), /^[A-Z]{3}$/);
      assert.match(String(segment.to), /^[A-Z]{3}$/);
      assert.notEqual(segment.from, segment.to);
      assert.match(String(segment.date), /^\d{4}-\d{2}-\d{2}(?:T|$)/);
      assert.ok(Number.isFinite(Date.parse(String(segment.date))));
      assert.match(String(segment.depTime), /^(?:[01]\d|2[0-3]):[0-5]\d$/);
      assert.match(String(segment.arrTime), /^(?:[01]\d|2[0-3]):[0-5]\d$/);
      assert.ok(["eco", "premium-eco", "biz"].includes(String(segment.cabin)));
      assert.equal(segment.pax, trip.travellerIds.length);
      assert.ok(Number.isInteger(segment.durationMinutes) && Number(segment.durationMinutes) > 0);
      assert.ok(Number.isInteger(segment.arrivalDayOffset) && Number(segment.arrivalDayOffset) >= 0);
      assert.equal(segment.simulated, true, "each leg is explicitly identified as simulated inventory");
      assert.equal("ticketNumber" in segment, false);
    }
    if (leg.reference) assert.match(leg.reference, /^PNR-/, "a reservation reference remains separate from a flight number");
    segments.push(...flightSegments);
  }
  assert.ok(segments.length > 0);
  return segments;
}

describe("Offline demo product flow", () => {
  it("each quick-start prompt agrees with its seeded origin and travel dates", () => {
    for (const scenario of scenarios) {
      assert.ok(scenario.seedTrip?.origin, `scenario ${scenario.id} supplies its origin explicitly`);
      for (const field of ["startDate", "endDate"]) {
        const date = String(scenario.seedTrip?.[field]).slice(0, 10);
        assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(scenario.seedPrompt.includes(date), `scenario ${scenario.id} prompt matches ${field}=${date}`);
      }
    }
  });

  it("defaults to offline mode even when a model credential exists", async () => {
    const { getGLM } = await import("../lib/llm/glm");
    const previousMode = process.env.SAFIRI_AI_MODE;
    const previousKey = process.env.ZHIPU_API_KEY;
    try {
      delete process.env.SAFIRI_AI_MODE;
      process.env.ZHIPU_API_KEY = "test-credential-that-must-not-be-used";
      assert.equal(getGLM(), null, "an existing key must not silently enable paid model calls");
    } finally {
      process.env.SAFIRI_AI_MODE = previousMode;
      process.env.ZHIPU_API_KEY = previousKey;
    }
  });

  it("keeps origin, destination, dates and group size from an unseeded travel request", async () => {
    // Five travellers exceed the Tier 3 trip cap, so the request carries a reason.
    const prepared = await tripResponse(await startRoute.POST(request({
      prompt: "Book a trip from Johannesburg to Cape Town for 5 travellers from 2030-09-17 to 2030-09-19 for the FSCA review.",
      justification: "Whole review team must attend the FSCA session in person.",
    })));
    assert.equal(prepared.submissionHold, undefined, "the reason given with the request is kept for submission");
    assert.equal(prepared.travellerIds.length, 1, "nobody is named, so nobody is guessed");
    assert.equal(prepared.unnamedTravellers, 4, "four seats wait to be named");
    // Naming them re-plans the cart, so the reason is given again at submission.
    const trip = await submitTyped(prepared, "Whole review team must attend the FSCA session in person.");
    assert.equal(trip.origin, "Johannesburg");
    assert.equal(trip.destination, "Cape Town");
    assert.equal(trip.startDate.slice(0, 10), "2030-09-17");
    assert.equal(trip.endDate.slice(0, 10), "2030-09-19");
    assert.equal(trip.travellerIds.length, 5);
    assert.equal(trip.stage, "approve");
    assert.equal(trip.status, "awaiting-approval");
    assert.ok(trip.totalZar > 0, "local inventory produces a real proposed total");
    assert.ok(trip.bookings.filter((b) => b.kind === "flight").length >= 2, "outbound and return are present");
    assert.ok(trip.bookings.some((b) => b.kind === "hotel"), "multi-day trip includes a hotel");
    assert.equal(trip.paymentRecord, undefined, "human approval is a hard stop");
    assertStageOutputs(trip);
  });

  it("the same over-policy request without a reason stays at plan, marked for the traveller's reason", async () => {
    let trip = await tripResponse(await startRoute.POST(request({
      prompt: "Book a trip from Johannesburg to Cape Town for 5 travellers from 2030-09-17 to 2030-09-19 for the FSCA review.",
    })));
    assert.equal(trip.stage, "plan");
    assert.ok(trip.bookings.length > 0, "the plan is prepared");
    assert.equal(trip.submissionHold?.code, "policy_justification_required");
    assert.equal(trip.submissionHold?.minChars, 10);
    assert.ok(trip.submissionHold?.ruleIds.includes("R02-tier-cap"));
    assert.equal(trip.approvals.length, 0);
    assertNotBooked(trip);
    // Seats nobody named are refused first; the trip stays as it is.
    await rejectAdvance(trip, { opKey: "confirm-plan", actorId: trip.ownerId }, 409);
    trip = await nameUnnamed(trip);
    await rejectAdvance(trip, { opKey: "confirm-plan", actorId: trip.ownerId }, 422);
    const submitted = await tripResponse(await advanceRoute.POST(request({ opKey: "confirm-plan", actorId: trip.ownerId, justification: "Whole review team must attend the FSCA session in person." }), params(trip.id)));
    assert.equal(submitted.stage, "approve");
    assert.equal(submitted.submissionHold, undefined);
  });

  it("asks for an unknown departure city and keeps the destination after a Chinese reply", async () => {
    let trip = await tripResponse(await startRoute.POST(request({ prompt: "明天去北京，当天返回。" })));
    assert.equal(trip.origin, "", "the departure city is not silently assumed");
    assert.equal(trip.destination, "Beijing");
    assert.equal(trip.brief?.status, "needs-clarification");
    assert.ok(trip.brief?.missing?.includes("origin"));
    assert.equal(trip.bookings.length, 0);
    trip = await tripResponse(await clarifyRoute.POST(request({ reply: "杭州" }), params(trip.id)));
    assert.equal(trip.origin, "Hangzhou");
    assert.equal(trip.destination, "Beijing");
    assert.equal(trip.brief?.status, "complete");
    trip = await submitTyped(trip);
    assert.equal(trip.stage, "approve");
  });

  it("keeps a partial Chinese brief and completes it after one return-date reply", async () => {
    let trip = await tripResponse(await startRoute.POST(request({
      prompt: "2030-09-17从约翰内斯堡去开普敦，下午五点前到，参加会议。",
    })));
    assert.equal(trip.brief?.status, "needs-clarification");
    assert.equal(trip.stage, "plan");
    assert.equal(trip.bookings.length, 0, "an incomplete request is not booked");
    assert.match(trip.brief?.pendingQuestion ?? "", /[\u4e00-\u9fff]/, "clarification matches the user's language");
    trip = await tripResponse(await clarifyRoute.POST(request({ reply: "2030-09-19返回。" }), params(trip.id)));
    assert.equal(trip.brief?.status, "complete");
    assert.equal(trip.destination, "Cape Town");
    assert.equal(trip.origin, "Johannesburg");
    assert.equal(trip.startDate.slice(0, 10), "2030-09-17");
    assert.equal(trip.endDate.slice(0, 10), "2030-09-19");
    assert.equal(trip.brief?.arriveByLocal, "17:00");
    trip = await submitTyped(trip);
    assert.equal(trip.stage, "approve");
    assertStageOutputs(trip);
  });

  it("does not submit inventory that misses an explicit arrival deadline", async () => {
    let trip = await tripResponse(await startRoute.POST(request({
      prompt: "Go from Johannesburg to Cape Town tomorrow, arrive by 06:00, return the same day.",
    })));
    assert.equal(trip.brief?.arriveByLocal, "06:00");
    assert.equal(trip.stage, "plan", "no available flight meets 06:00; planning must ask for a change");
    assert.equal(trip.bookings.length, 0, "an infeasible itinerary is not proposed for approval");
    assert.equal(trip.paymentRecord, undefined);
    assert.equal(trip.brief?.status, "needs-clarification");
    assert.ok(trip.brief?.pendingQuestion, "the user can adjust the impossible constraint");
    const originalDate = trip.startDate;
    trip = await tripResponse(await clarifyRoute.POST(request({ reply: "10:00" }), params(trip.id)));
    assert.equal(trip.brief?.arriveByLocal, "10:00");
    assert.equal(trip.startDate, originalDate);
    trip = await submitTyped(trip);
    assert.equal(trip.stage, "approve");
    const outbound = trip.bookings.find((b) => b.kind === "flight");
    assert.ok(outbound);
    assert.ok(String(outbound.metadata.arrTime) <= "10:00", "the revised proposal satisfies the deadline");
  });

  it("a generated same-day itinerary returns after the outbound flight arrives", async () => {
    const trip = await submitTyped(await tripResponse(await startRoute.POST(request({
      prompt: "明天从杭州去北京，当天返回。",
    }))));
    assert.equal(trip.stage, "approve");
    const flights = trip.bookings.filter((b) => b.kind === "flight");
    assert.equal(flights.length, 2);
    const minutes = (value: unknown) => {
      assert.equal(typeof value, "string");
      const [hours, minutes] = (value as string).split(":").map(Number);
      return hours * 60 + minutes;
    };
    assert.ok(minutes(flights[1].metadata.depTime) >= minutes(flights[0].metadata.arrTime) + 120,
      "return departs at least two hours after outbound arrival");
    assert.equal(trip.bookings.some((b) => b.kind === "hotel"), false);
    const segments = assertFlightMetadata(trip);
    assert.deepEqual(segments.map((s) => [s.from, s.to, s.pax]), [["HGH", "PEK", 1], ["PEK", "HGH", 1]]);
    assertStageOutputs(trip);
  });

  for (const id of ["01", "02", "03", "04", "05"]) {
    it(`scenario ${id}: approval produces confirmed inventory and one payment`, async () => {
      let trip = await startScenario(id);
      assert.equal(trip.stage, id === "01" ? "self-confirm" : "approve");
      assert.equal(trip.approvalWorkflow?.kind, id === "01" ? "self" : id === "02" ? "dual" : "single");
      assert.equal(trip.paymentRecord, undefined);
      const segments = assertFlightMetadata(trip);
      const originalTotal = trip.totalZar;
      const actor = trip.approvalWorkflow?.steps.find((step) => step.key === "approve")?.actorId ?? trip.ownerId;
      if (id === "01") {
        assert.equal(trip.startDate.slice(0, 10), trip.endDate.slice(0, 10), "day trip returns on the same day");
        assert.equal(trip.bookings.some((b) => b.kind === "hotel"), false);
      }
      if (id === "03") {
        assert.equal(trip.travellerIds.length, 5);
        assert.deepEqual(segments.map((s) => [s.from, s.to, s.pax]), [["JNB", "CPT", 5], ["CPT", "JNB", 5]]);
        assert.deepEqual(segments.map((s) => String(s.date).slice(0, 10)),
          [trip.startDate.slice(0, 10), trip.endDate.slice(0, 10)]);
      }
      if (id === "04") {
        assert.equal(trip.ownerId, "USR-mandla");
        assert.deepEqual(trip.travellerIds, ["USR-mandla"]);
        assert.deepEqual(segments.map((s) => [s.from, s.to, s.arrivalDayOffset]),
          [["JNB", "LHR", 1], ["LHR", "JNB", 1]], "the London itinerary keeps the overnight arrival offsets");
      }
      trip = await completeApproval(trip, actor);
      assert.equal(trip.stage, "done", "approval automatically prepares booking, payment and itinerary");
      assert.equal(trip.status, "booked");
      assert.equal(trip.paymentRecord?.chargedZar, originalTotal);
      assert.ok(trip.paymentRecord?.reference);
      assert.ok(trip.bookings.every((b) => b.status === "confirmed" && b.reference));
      assertFlightMetadata(trip);

      const payment = structuredClone(trip.paymentRecord);
      const finalApproval = id === "01" ? "confirm-booking" : id === "02" ? "finance-approve" : "approve";
      const finalApprover = id === "01" ? trip.ownerId : id === "02" ? "USR-mandla" : actor;
      const replay = await advanceRoute.POST(request({ opKey: finalApproval, actorId: finalApprover }), params(trip.id));
      await replay.text();
      const reloaded = await tripResponse(await tripRoute.GET(new Request("http://safiri.test"), params(trip.id)));
      assert.deepEqual(reloaded.paymentRecord, payment, "a repeated approval cannot charge again");
      assert.equal(store.db.state.auditLog.filter((e) => e.subjectId === trip.id && e.action === "payment:paid").length, 1);

      assert.equal(trip.stage, "done");
      assert.equal(trip.status, "booked");
      assertStageOutputs(trip);
    });
  }

  it("declining a proposal cancels without a payment", async () => {
    let trip = await startScenario("02");
    trip = await advance(trip, "decline", "USR-tshabalala");
    assert.equal(trip.stage, "cancelled");
    assert.equal(trip.status, "cancelled");
    assert.equal(trip.paymentRecord, undefined);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("the within-policy solo trip waits for its traveller's explicit booking confirmation", async () => {
    let trip = await startScenario("01");
    assert.equal(trip.approvalWorkflow?.kind, "self");
    assert.equal(trip.approvalWorkflow?.selfCapZar, 12000);
    assert.ok(trip.totalZar <= 12000);
    assert.equal(trip.stage, "self-confirm");
    assert.deepEqual(trip.approvals.map(({ stepId, approverId, decision }) => ({ stepId, approverId, decision })), [
      { stepId: "policy-auto", approverId: "Approval-01", decision: "auto" },
    ], "policy approval is recorded without inventing a manager decision");
    assertNotBooked(trip);
    await rejectAdvance(trip, { opKey: "approve", actorId: "USR-tshabalala" }, 409);
    await rejectAdvance(trip, { opKey: "confirm-booking", actorId: "USR-tshabalala" }, 403);
    trip = await advance(trip, "confirm-booking", trip.ownerId);
    assert.equal(trip.stage, "done");
    assert.equal(trip.paymentRecord?.chargedZar, trip.totalZar);
    assert.deepEqual(trip.approvals.map(({ stepId, approverId, decision }) => ({ stepId, approverId, decision })), [
      { stepId: "policy-auto", approverId: "Approval-01", decision: "auto" },
      { stepId: "self-confirm", approverId: "USR-sipho", decision: "approve" },
    ]);
    assertStageOutputs(trip);
  });

  it("the solo traveller can cancel before booking even after automatic policy approval", async () => {
    let trip = await startScenario("01");
    trip = await advance(trip, "cancel-booking", trip.ownerId);
    assert.equal(trip.stage, "cancelled");
    assert.equal(trip.status, "cancelled");
    assertNotBooked(trip);
    assert.equal(trip.approvals.at(-1)?.stepId, "self-confirm");
    assert.equal(trip.approvals.at(-1)?.decision, "decline");
    await rejectAdvance(trip, { opKey: "confirm-booking", actorId: trip.ownerId }, 409);
  });

  it("self-service requests outside the allowance or policy fall back to manager approval", async () => {
    const fixture = scenarios.find((item) => item.id === "01")!;
    for (const reason of ["allowance", "cabin"]) {
      const tripSeed = structuredClone(fixture.seedTrip) as Partial<Trip>;
      const flight = tripSeed.bookings!.find((booking) => booking.kind === "flight")!;
      if (reason === "allowance") flight.amountZar = 13000;
      else flight.metadata = { ...flight.metadata, class: "biz", cabin: "biz" };
      const trip = await tripResponse(await startRoute.POST(request({
        prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: "booking", tripSeed,
        justification: "Board presentation in Durban; overnight preparation on the flight.",
      })));
      assert.equal(trip.approvalWorkflow?.kind, "single", `${reason} failure requires a manager`);
      assert.equal(trip.stage, "approve");
      assert.equal(trip.approvals.some((decision) => decision.stepId === "policy-auto" && decision.decision === "auto"), false);
      assertNotBooked(trip);
      await rejectAdvance(trip, { opKey: "confirm-booking", actorId: trip.ownerId }, 409);
    }
  });

  it("a business-class self-service request without a reason stays at plan, marked for the traveller's reason", async () => {
    const fixture = scenarios.find((item) => item.id === "01")!;
    const tripSeed = structuredClone(fixture.seedTrip) as Partial<Trip>;
    const flight = tripSeed.bookings!.find((booking) => booking.kind === "flight")!;
    flight.metadata = { ...flight.metadata, class: "biz", cabin: "biz" };
    const trip = await tripResponse(await startRoute.POST(request({
      prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: "booking", tripSeed,
    })));
    assert.equal(trip.stage, "plan");
    assert.equal(trip.submissionHold?.code, "policy_justification_required");
    assert.deepEqual(trip.submissionHold?.ruleIds, ["R03-class"]);
    assert.equal(trip.approvals.some((decision) => decision.stepId === "policy-auto"), false);
    assertNotBooked(trip);
  });

  it("a price increase after the automatic policy check requires manager review before booking", async () => {
    let trip = await startScenario("01");
    const cart = await import("../app/api/trips/[id]/cart/route");
    trip = await tripResponse(await cart.PUT(request({ kind: "flight", booking: { amountZar: 13000 } }), params(trip.id)));
    assert.equal(trip.stage, "self-confirm");
    trip = await advance(trip, "confirm-booking", trip.ownerId);
    assert.equal(trip.approvalWorkflow?.kind, "single");
    assert.equal(trip.stage, "approve");
    assert.equal(trip.status, "awaiting-approval");
    assert.equal(trip.approvals.some((decision) => decision.stepId === "self-confirm"), false,
      "the expired policy decision does not record a successful self confirmation");
    assertNotBooked(trip);
    trip = await advance(trip, "approve", "USR-tshabalala");
    assert.equal(trip.stage, "done");
    assert.equal(trip.paymentRecord?.chargedZar, trip.totalZar);
  });

  it("Lagos requires separate department and CFO decisions before any reservation or payment", async () => {
    let trip = await startScenario("02");
    assert.equal(trip.approvalWorkflow?.kind, "dual");
    assert.equal(trip.stage, "approve");
    assert.equal(trip.approvals.length, 0);
    assertNotBooked(trip);
    trip = await advance(trip, "approve", "USR-tshabalala");
    assert.equal(trip.stage, "finance-approve");
    assert.equal(trip.status, "awaiting-approval");
    assert.deepEqual(trip.approvals.map(({ stepId, approverId, decision }) => ({ stepId, approverId, decision })), [
      { stepId: "approve", approverId: "USR-tshabalala", decision: "approve" },
    ]);
    assertNotBooked(trip);
    trip = await tripResponse(await tripRoute.GET(new Request("http://safiri.test"), params(trip.id)));
    assert.equal(trip.stage, "finance-approve", "refresh preserves the pending CFO gate");
    assertNotBooked(trip);
    trip = await advance(trip, "finance-approve", "USR-mandla");
    assert.equal(trip.stage, "done");
    assert.ok(trip.bookings.every((booking) => booking.status === "confirmed" && booking.reference));
    assert.equal(trip.paymentRecord?.chargedZar, trip.totalZar);
    assert.deepEqual(trip.approvals.map(({ stepId, approverId, decision }) => ({ stepId, approverId, decision })), [
      { stepId: "approve", approverId: "USR-tshabalala", decision: "approve" },
      { stepId: "finance-approve", approverId: "USR-mandla", decision: "approve" },
    ]);
    assertStageOutputs(trip);
  });

  it("either Lagos approver can terminate the request without a booking or charge", async () => {
    for (const rejectingGate of ["approve", "finance-approve"]) {
      let trip = await startScenario("02");
      if (rejectingGate === "finance-approve") trip = await advance(trip, "approve", "USR-tshabalala");
      trip = await advance(trip, rejectingGate === "approve" ? "decline" : "finance-decline",
        rejectingGate === "approve" ? "USR-tshabalala" : "USR-mandla");
      assert.equal(trip.stage, "cancelled");
      assert.equal(trip.status, "cancelled");
      assert.equal(trip.approvals.at(-1)?.stepId, rejectingGate);
      assert.equal(trip.approvals.at(-1)?.decision, "decline");
      assertNotBooked(trip);
      await rejectAdvance(trip, { opKey: "finance-approve", actorId: "USR-mandla" }, 409);
    }
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("out-of-order, repeated, wrong-role and stale approval requests cannot bypass the CFO gate", async () => {
    let trip = await startScenario("02");
    for (const opKey of ["finance-approve", "confirm-booking", "confirm-cart", "pay"]) {
      await rejectAdvance(trip, { opKey, actorId: "USR-mandla" }, 409);
    }
    await rejectAdvance(trip, { opKey: "approve", actorId: "USR-sipho" }, 403);
    trip = await advance(trip, "approve", "USR-tshabalala");
    await rejectAdvance(trip, { opKey: "approve", actorId: "USR-tshabalala" }, 409);
    await rejectAdvance(trip, { opKey: "finance-approve", actorId: "USR-tshabalala" }, 403);
    await rejectAdvance(trip, { opKey: "finance-approve", actorId: "USR-mandla", expectedStage: "approve" }, 409);
    assertNotBooked(store.db.state.trips.find((item) => item.id === trip.id)!);
    trip = await advance(trip, "finance-approve", "USR-mandla");
    assert.equal(trip.stage, "done");
    assert.equal(trip.approvals.length, 2);
    assertStageOutputs(trip);
  });

  it("reservation and payment tools cannot bypass an unfinished approval workflow", async () => {
    const { callTool } = await import("../lib/agents/tools");
    for (const id of ["01", "02"]) {
      let trip = await startScenario(id);
      if (id === "02") trip = await advance(trip, "approve", "USR-tshabalala");
      const before = structuredClone(store.db.state.trips.find((item) => item.id === trip.id));
      for (const name of ["reserve_flight", "reserve_hotel", "reserve_ground", "charge_card"]) {
        const result = await store.db.tx(() => callTool(name, { tripId: trip.id }, { actorId: trip.ownerId, tripId: trip.id }));
        assert.equal(result.ok, false, `${name} requires all approvals at ${trip.stage}`);
        assert.match(result.error ?? "", /approval|not allowed/i);
        assert.deepEqual(store.db.state.trips.find((item) => item.id === trip.id), before);
      }
      assertNotBooked(trip);
    }
  });

  it("trip creation cannot import completed approvals, a payment stage or fabricated reservations", async () => {
    const fixture = scenarios.find((item) => item.id === "02")!;
    for (const injectPayment of [false, true]) {
      const tripSeed = structuredClone(fixture.seedTrip) as Partial<Trip>;
      Object.assign(tripSeed, {
        id: "TRIP-client-injected", stage: "pay", status: "approved", approvedCapZar: 999999,
        approvals: [
          { stepId: "approve", approverId: "USR-tshabalala", decision: "approve", decidedAt: "2026-09-15T09:00:00Z" },
          { stepId: "finance-approve", approverId: "USR-mandla", decision: "approve", decidedAt: "2026-09-15T09:00:00Z" },
        ],
      });
      tripSeed.bookings = tripSeed.bookings!.map((booking) => ({
        ...booking, status: "confirmed", reference: "PNR-client-injected", heldUntil: "2099-01-01T00:00:00Z",
      }));
      if (injectPayment) tripSeed.paymentRecord = {
        chargedZar: 1, cardLast4: "0000", settledAt: "2026-09-15T09:00:00Z", reference: "CHG-client-injected",
      };
      let trip = await tripResponse(await startRoute.POST(request({
        prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: "booking", tripSeed,
      })));
      assert.notEqual(trip.id, "TRIP-client-injected", "the server owns a new trip's identity");
      assert.equal(trip.stage, "approve");
      assert.equal(trip.status, "awaiting-approval");
      assert.equal(trip.approvals.length, 0, "seeded decisions do not constitute human approval");
      assertNotBooked(trip);
      await rejectAdvance(trip, { opKey: "advance-to-distribute", actorId: "USR-sipho" }, 409);
      trip = await completeApproval(trip);
      assert.equal(trip.stage, "done", "legitimate sequential approvals still complete the sanitized request");
      assert.notEqual(trip.paymentRecord?.reference, "CHG-client-injected");
      assert.equal(trip.paymentRecord?.chargedZar, trip.totalZar);
    }
  });

  it("a later decline overrides an earlier approval and cancelled records cannot reserve or pay", async () => {
    const { hasGateApproval } = await import("../lib/pipeline/approval");
    const { callTool } = await import("../lib/agents/tools");
    for (const legacy of [false, true]) {
      const started = await startScenario("03");
      await store.db.tx(() => {
        const trip = store.db.state.trips.find((item) => item.id === started.id)!;
        // Model a persisted decision history whose manager later withdrew approval.
        trip.approvals.push(
          { stepId: "approve", approverId: "USR-tshabalala", decision: "approve", decidedAt: "2026-09-15T09:00:00Z" },
          { stepId: "approve", approverId: "USR-tshabalala", decision: "decline", decidedAt: "2026-09-15T09:01:00Z" },
        );
        if (legacy) delete trip.approvalWorkflow;
        else assert.equal(hasGateApproval(trip, "approve"), false, "the latest decision supersedes an older yes");
        trip.stage = "cancelled";
        trip.status = "cancelled";
      });
      const before = structuredClone(store.db.state.trips.find((item) => item.id === started.id)!);
      for (const name of ["reserve_flight", "reserve_hotel", "reserve_ground", "charge_card"]) {
        const result = await store.db.tx(() => callTool(name, { tripId: started.id }, { actorId: started.ownerId, tripId: started.id }));
        assert.equal(result.ok, false, `${name} must reject ${legacy ? "legacy" : "workflow"} cancelled trips`);
        assert.match(result.error ?? "", /cancel|not allowed|approval/i);
        assert.deepEqual(store.db.state.trips.find((item) => item.id === started.id), before);
      }
      assertNotBooked(before);
    }
  });

  it("paid and cancelled trips reject cart changes and preserve amounts and references", async () => {
    const cart = await import("../app/api/trips/[id]/cart/route");
    let booked = await completeApproval(await startScenario("03"));
    const cancelled = await advance(await startScenario("02"), "decline", "USR-tshabalala");
    for (const trip of [booked, cancelled]) {
      const before = structuredClone(store.db.state.trips.find((item) => item.id === trip.id));
      const response = await cart.PUT(request({ kind: "flight", booking: {
        amountZar: 1, vendor: "Changed after decision", reference: "PNR-client-injected",
      } }), params(trip.id));
      await response.text();
      assert.equal(response.status, 409, `cart edits must be rejected at ${trip.stage}`);
      assert.deepEqual(store.db.state.trips.find((item) => item.id === trip.id), before,
        "rejected cart edits leave the receipt, itinerary and paid amount consistent");
    }
    const afterFinish = await cart.PUT(request({ kind: "hotel", booking: { amountZar: 1 } }), params(booked.id));
    assert.equal(afterFinish.status, 409, await afterFinish.text());
    assert.equal(store.db.state.trips.find((item) => item.id === booked.id)?.totalZar, booked.paymentRecord?.chargedZar);
  });

  it("team approval remains one manager step and pre-workflow records retain their legacy behavior", async () => {
    for (const legacy of [false, true]) {
      let trip = await startScenario("03");
      assert.equal(trip.approvalWorkflow?.kind, "single");
      assert.equal(trip.stage, "approve");
      if (legacy) {
        await store.db.tx(() => { delete store.db.state.trips.find((item) => item.id === trip.id)!.approvalWorkflow; });
      }
      trip = await advance(trip, "approve", "USR-tshabalala");
      assert.equal(trip.stage, "done");
      assert.equal(trip.approvals.length, 1);
      assert.equal(trip.approvals[0].stepId, legacy ? "stage-approve" : "approve");
      assert.equal(trip.approvals[0].approverId, "USR-tshabalala");
      assert.ok(trip.paymentRecord);
      assertStageOutputs(trip);
    }
  });

  it("route_approval and pre-workflow approvals use the organisation's approval settings", async () => {
    const { callTool } = await import("../lib/agents/tools");
    const route = async (flowId: string, travellerId: string) =>
      (await store.db.tx(() => callTool("route_approval", { flowId, travellerId }, { actorId: "test" }))).result as Record<string, unknown>;
    assert.equal((await route("FLOW-manager", "USR-sipho")).approverId, "USR-tshabalala", "the direct manager");
    assert.equal((await route("FLOW-international", "USR-mandla")).approverId, "USR-tshabalala",
      "a traveller without a manager goes to the configured approver, as scenario 04's workflow does");
    store.db.state.approvalFlows.push(
      { id: "FLOW-test-cfo", orgId: store.db.state.organizations[0].id, version: "1", scope: "test", isLive: true, steps: [{ id: "c", kind: "cfo", slaMinutes: 60 }] } as never,
      { id: "FLOW-test-head", orgId: store.db.state.organizations[0].id, version: "1", scope: "test", isLive: true, steps: [{ id: "d", kind: "dept-head", slaMinutes: 60 }] } as never,
    );
    assert.equal((await route("FLOW-test-cfo", "USR-sipho")).approverId, "USR-mandla");
    assert.equal((await route("FLOW-test-head", "USR-sipho")).approverId, "USR-tshabalala");
    const policy = store.db.state.organizations[0].approvalPolicy!;
    policy.financeApproverId = "USR-finance";
    assert.equal((await route("FLOW-test-cfo", "USR-sipho")).approverId, "USR-finance", "a changed setting is used, not a fixed person");
    policy.financeApproverId = null as never;
    assert.equal((await route("FLOW-test-cfo", "USR-sipho")).error, "approval_routing_unresolved", "an unset role is an error, not a default");

    // A trip saved before approval workflows existed, whose manager has since left.
    let trip = await startScenario("03");
    await store.db.tx(() => { delete store.db.state.trips.find((item) => item.id === trip.id)!.approvalWorkflow; });
    store.db.state.users.find((u) => u.id === "USR-tshabalala")!.deactivatedAt = "2026-09-01T00:00:00.000Z";
    await rejectAdvance(trip, { opKey: "approve", actorId: "USR-tshabalala" }, 409);
    const response = await advanceRoute.POST(request({ opKey: "approve", actorId: "USR-tshabalala" }), params(trip.id));
    assert.match(JSON.stringify(await response.json()), /Approval routing failed/);
    assertNotBooked(store.db.state.trips.find((item) => item.id === trip.id)!);
  });

  it("a revised agent quote preserves the existing approval cap", async () => {
    const trip = await startScenario("01");
    const cap = trip.approvedCapZar;
    assert.ok(cap && cap > 0);
    const { callTool } = await import("../lib/agents/tools");
    const before = structuredClone(store.db.state.trips.find((t) => t.id === trip.id));
    const invented = await store.db.tx(() => callTool("propose_cart", {
      flights: [{ vendor: "FlySafair", from: "JNB", to: "DUR", amountZar: 99 }],
    }, { actorId: trip.ownerId, tripId: trip.id }));
    assert.equal((invented.result as { error?: string }).error, "offer_id_required", "a caller cannot set its own price");
    const unknown = await store.db.tx(() => callTool("propose_cart", {
      flights: [{ offerId: "demo.fl.JNB.DUR.20260916.eco.1.FA999.q20260915T09" }],
    }, { actorId: trip.ownerId, tripId: trip.id }));
    assert.equal((unknown.result as { error?: string }).error, "unknown_offer", "only offers that search issued are accepted");
    assert.deepEqual(store.db.state.trips.find((t) => t.id === trip.id), before, "refused proposals leave the cart unchanged");
    // A dearer real offer: the same flight for three seats.
    const search = await callTool("search_flights", { from: "JNB", to: "DUR", paxCount: 3, date: trip.startDate }, { actorId: trip.ownerId });
    const fare = (search.result as { fares: Array<{ offerId: string; totalForPaxZar: number }> }).fares[0];
    assert.ok(fare.totalForPaxZar > cap * 1.3);
    const result = await store.db.tx(() => callTool("propose_cart", {
      flights: [{ offerId: fare.offerId }],
    }, { actorId: trip.ownerId, tripId: trip.id }));
    assert.equal(result.ok, true);
    const updated = store.db.state.trips.find((t) => t.id === trip.id)!;
    assert.equal(updated.totalZar, fare.totalForPaxZar, "the price comes from the offer");
    assert.equal(updated.bookings[0].offerId, fare.offerId);
    assert.equal(updated.approvedCapZar, cap, "a higher proposal cannot raise its own approved budget");
    assert.equal(updated.paymentRecord, undefined);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("each scenario keeps its total and carries rule-based VAT and a simulated-data source", async () => {
    const expected: Record<string, { total: number; vat: number[] }> = {
      "01": { total: 1840, vat: [120, 120] },
      "02": { total: 41240, vat: [0, 0, 0, 0] },
      "03": { total: 29860, vat: [1620, 2097.39, 0] },
      "04": { total: 117400, vat: [0, 0, 0] },
      "05": { total: 7280, vat: [193.04, 756.52] },
    };
    for (const [id, { total, vat }] of Object.entries(expected)) {
      const trip = await startScenario(id);
      assert.equal(trip.totalZar, total, `scenario ${id} total is unchanged`);
      assert.deepEqual(trip.bookings.map((b) => b.vatZar), vat, `scenario ${id} VAT per leg`);
      for (const leg of trip.bookings) {
        assert.equal(leg.source, "demo", "fixture legs are labelled as simulated");
        assert.equal(leg.offerId, undefined, "fixture legs are not search offers");
        assert.ok(leg.vatCategory);
      }
    }
    const expense = await startScenario("06");
    const receipts = store.db.state.receipts.filter((r) => r.tripId === expense.id);
    assert.equal(expense.totalZar, 7730);
    assert.deepEqual(receipts.map((r) => r.vatZar), [193.04, 0, 378.26, 168.26, 0, 9.91, 41.74, 0, 92.87, 7.04, 25.83, 0, 7.83]);
  });

  it("an expired quote is re-quoted before booking without rewriting the approved cap", async () => {
    const previousDate = process.env.SAFIRI_DEMO_DATE;
    try {
      let trip = await submitTyped(await tripResponse(await startRoute.POST(request({
        prompt: "Book a trip from Johannesburg to Cape Town for 2 travellers from 2030-09-17 to 2030-09-19 for the FSCA review.",
      }))));
      assert.equal(trip.stage, "approve");
      const quoted = trip.bookings.filter((b) => b.kind === "flight" || b.kind === "hotel");
      assert.equal(quoted.length, 3);
      for (const leg of quoted) {
        assert.equal(leg.source, "demo");
        assert.ok(leg.offerId?.startsWith("demo."));
        assert.equal(leg.quotedAt, "2026-09-15T09:00:00.000Z", "quotes use the demo business clock");
        assert.equal(leg.quoteExpiresAt, "2026-09-16T09:00:00.000Z");
      }
      const flights = trip.bookings.filter((b) => b.kind === "flight");
      assert.deepEqual(flights.map((b) => b.metadata.date), ["2030-09-17", "2030-09-19"], "searches use the trip's own dates");
      assert.equal(flights[0].metadata.departureAt, `2030-09-17T${flights[0].metadata.depTime}:00+02:00`);
      const hotel = trip.bookings.find((b) => b.kind === "hotel")!;
      assert.deepEqual([hotel.metadata.checkIn, hotel.metadata.checkOut], ["2030-09-17", "2030-09-19"]);
      const total = trip.totalZar;
      const firstOffers = quoted.map((b) => b.offerId);

      // The approval arrives two business days later, after the quotes lapsed.
      process.env.SAFIRI_DEMO_DATE = "2026-09-17";
      trip = await completeApproval(trip);
      assert.equal(trip.stage, "done");
      assert.equal(trip.approvedCapZar, total, "the cap is the amount the manager approved");
      assert.equal(trip.totalZar, total, "the demo price is unchanged by the re-quote");
      assert.equal(trip.paymentRecord?.chargedZar, total);
      const requoted = trip.bookings.filter((b) => b.kind === "flight" || b.kind === "hotel");
      for (const leg of requoted) {
        assert.equal(leg.quotedAt, "2026-09-17T09:00:00.000Z", "legs carry the fresh quote");
        assert.ok(!firstOffers.includes(leg.offerId), "each leg names a new offer");
      }
      const audit = store.db.state.auditLog.filter((e) => e.subjectId === trip.id);
      const reserved = audit.find((e) => e.action === "booking:reserved");
      assert.deepEqual((reserved?.payload as { legs: Array<{ offerId: string; source: string }> }).legs.map((l) => [l.offerId, l.source]),
        requoted.map((b) => [b.offerId, "demo"]), "the booking audit names the fresh offers and their source");
      assert.equal(audit.filter((e) => e.action === "payment:paid").length, 1);
      assertStageOutputs(trip);
    } finally {
      if (previousDate === undefined) delete process.env.SAFIRI_DEMO_DATE;
      else process.env.SAFIRI_DEMO_DATE = previousDate;
    }
  });

  it("a quote that lapses before booking sends the cart back through search", async () => {
    const previousDate = process.env.SAFIRI_DEMO_DATE;
    try {
      let trip = await submitTyped(await tripResponse(await startRoute.POST(request({
        prompt: "Book a trip from Johannesburg to Durban for 1 traveller from 2030-10-01 to 2030-10-02.",
      }))));
      assert.equal(trip.stage, "approve");
      // A distinctive approved amount, so any rewrite would show.
      const cap = trip.totalZar + 500;
      const approver = trip.approvalWorkflow!.steps.find((step) => step.key === "approve")!.actorId;
      // Approved while the quote was valid and paused at the cart review.
      await store.db.tx(() => {
        const saved = store.db.state.trips.find((t) => t.id === trip.id)!;
        saved.approvals.push({ stepId: "approve", round: 1, approverId: approver, decision: "approve", decidedAt: new Date().toISOString() });
        saved.stage = "search";
        saved.status = "approved";
        saved.approvedCapZar = cap;
      });
      process.env.SAFIRI_DEMO_DATE = "2026-09-20";
      trip = await advance(trip, "confirm-cart", trip.ownerId);
      const audit = store.db.state.auditLog.filter((e) => e.subjectId === trip.id);
      const reroute = audit.find((e) => e.action === "pipeline:quotes:expired-requote");
      assert.ok(reroute, "entering Book with a lapsed quote reroutes to search");
      assert.equal((reroute.payload as { expiredQuotes: unknown[] }).expiredQuotes.length, 3);
      assert.equal(audit.some((e) => e.action === "booking:reserved"), false, "nothing is reserved on the expired quote");
      assert.equal(trip.stage, "search", "the fresh cart differs from the approved amount, so the traveller confirms it again");
      assert.ok(trip.bookings.every((b) => b.quotedAt === "2026-09-20T09:00:00.000Z" && !b.reference));
      assert.equal(trip.approvedCapZar, cap, "re-quoting does not rewrite the approved cap");
      trip = await advance(trip, "confirm-cart", trip.ownerId);
      assert.equal(trip.stage, "done");
      assert.equal(trip.approvedCapZar, cap);
      assert.equal(trip.paymentRecord?.chargedZar, trip.totalZar);
      assert.equal(trip.holdsExpired, undefined, "no hold had lapsed");
    } finally {
      if (previousDate === undefined) delete process.env.SAFIRI_DEMO_DATE;
      else process.env.SAFIRI_DEMO_DATE = previousDate;
    }
  });

  it("scenario 06: resolving a receipt twice and continuing creates one VAT claim", async () => {
    let trip = await startScenario("06");
    assert.equal(trip.totalZar, 7730, "the expense trip starts with its actual receipt total");
    const receipts = store.db.state.receipts.filter((r) => r.tripId === trip.id);
    assert.equal(receipts.length, 13);
    assert.deepEqual([...new Set(receipts.map((r) => r.date))].sort(),
      [trip.startDate.slice(0, 10), trip.endDate.slice(0, 10)].sort(),
      "the two receipt dates match the expense trip instead of a fixed historical month");
    trip = await advance(trip, "review-flags");
    const flagged = store.db.state.receipts.filter((r) => r.tripId === trip.id && r.status === "flag");
    assert.ok(flagged.length > 0);
    for (const receipt of flagged) {
      for (let i = 0; i < 2; i++) {
        const response = await resolveRoute.POST(request({ receiptId: receipt.id, decision: "business", actorId: trip.ownerId }));
        assert.equal(response.status, 200);
      }
    }
    trip = await advance(trip, "flag-business", "USR-finance");
    trip = await advance(trip, "post-gl", "USR-finance");
    trip = await advance(trip, "finish-expense", "USR-finance");
    assert.equal(trip.stage, "done");
    assert.deepEqual(flagged.map((r) => r.vendor), ["Truth Coffee", "Uber · office → airport", "Spar groceries (snacks)"]);
    for (const receipt of flagged) {
      const claims = store.db.state.vatInvoices.filter((v) => v.receiptId === receipt.id);
      // A zero-VAT receipt (the Uber ride) never has a claim; the others exactly one.
      assert.equal(claims.length, receipt.vatZar > 0 ? 1 : 0, `${receipt.vendor} has ${receipt.vatZar > 0 ? "exactly one VAT claim" : "no VAT claim"}`);
      if (claims.length) assert.equal(claims[0].vatZar, receipt.vatZar);
    }
    assertStageOutputs(trip);
  });

  it("a personal receipt is excluded from the persisted claim throughout expense reconciliation", async () => {
    let trip = await startScenario("06");
    assert.equal(trip.totalZar, 7730);
    trip = await advance(trip, "review-flags");
    const receipt = store.db.state.receipts.find((r) => r.tripId === trip.id && r.vendor === "Truth Coffee");
    assert.ok(receipt);
    const response = await resolveRoute.POST(request({ receiptId: receipt.id, decision: "personal", actorId: trip.ownerId }));
    assert.equal(response.status, 200);
    trip = await tripResponse(await tripRoute.GET(new Request("http://safiri.test"), params(trip.id)));
    assert.equal(trip.totalZar, 7654, "the route persists the new claim amount immediately");
    assert.equal(store.db.state.vatInvoices.some((v) => v.receiptId === receipt.id), false);
    await decideQueuedReceipts(trip);
    for (const opKey of ["flag-personal", "post-gl", "finish-expense"]) {
      trip = await advance(trip, opKey, "USR-finance");
      assert.equal(trip.totalZar, 7654, `${opKey} preserves the amount after excluding the personal receipt`);
    }
    assert.equal(trip.stage, "done");
    assertStageOutputs(trip);
  });

  it("starting expenses twice reuses the completed booking's expense trip", async () => {
    let trip = await startScenario("01");
    trip = await completeApproval(trip);
    const first = await tripResponse(await expenseRoute.POST(request({}), params(trip.id)));
    const receiptCount = store.db.state.receipts.filter((r) => r.tripId === first.id).length;
    assert.ok(receiptCount > 0);
    assert.equal(first.totalZar, 7730);
    for (const receipt of store.db.state.receipts.filter((r) => r.tripId === first.id)) {
      assert.ok(receipt.date >= trip.startDate.slice(0, 10) && receipt.date <= trip.endDate.slice(0, 10),
        "receipts generated from a booking stay within the source trip's dates");
    }
    const second = await tripResponse(await expenseRoute.POST(request({}), params(trip.id)));
    assert.equal(second.id, first.id);
    assert.equal(store.db.state.receipts.filter((r) => r.tripId === first.id).length, receiptCount);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("replays every scenario with identical business outputs after a fresh demo seed", async () => {
    const run = async (id: string) => {
      seed(42);
      let trip = await startScenario(id);
      if (trip.pipeline === "booking") {
        trip = await completeApproval(trip);
      } else {
        for (const op of ["review-flags", "flag-business", "post-gl", "finish-expense"]) {
          // Finance decides the queue (following each suggestion) before the stage's own choice.
          if (op === "flag-business") await decideQueuedReceipts(trip, { "Spar groceries (snacks)": "reject" });
          trip = await advance(trip, op, "USR-finance");
        }
      }
      assert.equal(trip.stage, "done");
      assert.equal(store.verifyAuditChain(), -1);
      return businessValue({
        trip,
        receipts: store.db.state.receipts.filter((r) => r.tripId === trip.id),
        vatInvoices: store.db.state.vatInvoices.filter((v) => v.tripId === trip.id),
        audit: store.db.state.auditLog.map(({ action, actorId, payload }) => ({ action, actorId, payload })),
      });
    };
    for (const id of ["01", "02", "03", "04", "05", "06"]) {
      assert.deepEqual(await run(id), await run(id), `scenario ${id}: same seed gives the same proposal, decisions, references and explanation`);
    }
  });

  it("retrying a prepared stage gives the same explanation without a model", async () => {
    const retry = await import("../app/api/trips/[id]/retry-stage/route");
    let trip = await startScenario("03");
    const before = businessValue(trip.stageOutputs?.at(-1));
    trip = await tripResponse(await retry.POST(request({}), params(trip.id)));
    assert.equal(trip.stage, "approve");
    assert.deepEqual(businessValue(trip.stageOutputs?.at(-1)), before);
    assert.equal(trip.paymentRecord, undefined, "retry does not bypass the human approval gate");
  });

  it("the direct model client rejects demo requests before reaching its transport", async () => {
    // A fresh process uses the actual client method, not the workflow spy.
    const source = `
      const { GLMClient } = require('./lib/llm/glm.ts');
      let networkCalls = 0;
      globalThis.fetch = async () => { networkCalls++; throw new Error('Network forbidden'); };
      (async () => {
        let status;
        try {
          await new GLMClient({ apiKey: 'synthetic-test-key', baseURL: 'https://example.invalid/' })
            .chat([{ role: 'user', content: 'This demo must not call a model.' }]);
        } catch (error) { status = error.status; }
        console.log(JSON.stringify({ status, networkCalls }));
      })();
    `;
    const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--eval", source], {
      cwd: process.cwd(), env: { ...process.env, SAFIRI_AI_MODE: "demo", SAFIRI_DATA_FILE: ":memory:" },
      timeout: 15_000, maxBuffer: 1024 * 1024,
    });
    assert.deepEqual(JSON.parse(stdout.trim()), { status: 403, networkCalls: 0 });
  });

  it("repeated payment tool calls preserve the recorded charge and keep other trips separate", async () => {
    let trip = await startScenario("01");
    trip = await completeApproval(trip);
    const existingPayment = structuredClone(trip.paymentRecord);
    assert.ok(existingPayment);
    const { callTool } = await import("../lib/agents/tools");
    for (let i = 0; i < 2; i++) {
      const response = await store.db.tx(() => callTool("charge_card", { tripId: trip.id }, { actorId: trip.ownerId, tripId: trip.id }));
      assert.equal(response.ok, true);
      assert.deepEqual(response.result, { reference: existingPayment.reference, chargedZar: existingPayment.chargedZar });
      assert.deepEqual(store.db.state.trips.find((item) => item.id === trip.id)?.paymentRecord, existingPayment);
    }
    let second = await startScenario("01");
    second = await completeApproval(second);
    assert.notEqual(second.id, trip.id);
    assert.notEqual(second.paymentRecord?.reference, existingPayment.reference);
    assert.equal(second.paymentRecord?.chargedZar, existingPayment.chargedZar);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("group passport intake always uses the same labelled fixture and never uploads to vision", async () => {
    const collect = await import("../app/api/trips/[id]/collect/route");
    const ocr = await import("../app/api/collect/[token]/ocr/route");
    const submit = await import("../app/api/collect/[token]/submit/route");
    const context = await import("../app/api/collect/[token]/route");
    const trip = await startScenario("03");
    const opened = await collect.POST(request({}), params(trip.id));
    assert.equal(opened.status, 200);
    const { sessions } = await opened.json();
    assert.equal(sessions.length, 5);
    const session = sessions.find((item: { status: string }) => item.status === "pending") ?? sessions[0];
    const tokenParams = { params: Promise.resolve({ token: session.token }) };
    // Synthetic data URLs contain no user document or credential.
    const first = await ocr.POST(request({ image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB" }), tokenParams);
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.source, "demo-fixture");
    assert.equal(firstBody.simulated, true);
    assert.match(firstBody.extracted.passportNumber, /^DEMO-/);
    const second = await ocr.POST(request({ image: "data:image/jpeg;base64,ZmFrZS1kZW1vLWltYWdl" }), tokenParams);
    const secondBody = await second.json();
    assert.equal(second.status, 200);
    assert.deepEqual(secondBody.extracted, firstBody.extracted, "the fixture depends on the traveller, not uploaded image contents");
    const saved = await submit.POST(request({ fields: firstBody.extracted, dietary: "Vegetarian", seatPreference: "aisle" }), tokenParams);
    assert.equal(saved.status, 200);
    const readBack = await context.GET(new Request("http://safiri.test"), tokenParams);
    const { context: persisted } = await readBack.json();
    assert.equal(persisted.status, "collected");
    assert.deepEqual(persisted.extracted, firstBody.extracted);
    assert.equal(persisted.dietary, "Vegetarian");
    assert.equal(networkCalls, 0, "even a configured credential cannot send passport images outside the demo");
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("inventory and downloadable itinerary APIs work locally with repeatable content", async () => {
    const flights = await import("../app/api/inventory/flights/route");
    const hotels = await import("../app/api/inventory/hotels/route");
    for (const [handler, url] of [
      [flights.GET, "http://safiri.test/api/inventory/flights?from=JNB&to=CPT&pax=5&cabin=eco"],
      [hotels.GET, "http://safiri.test/api/inventory/hotels?city=CPT&nights=2&rooms=3"],
    ] as const) {
      const first = await handler(new Request(url));
      const second = await handler(new Request(url));
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      const initial = await first.json();
      assert.ok(initial.count > 0);
      assert.deepEqual(await second.json(), initial);
    }
    const exports = await import("../app/api/trips/[id]/export/route");
    let trip = await startScenario("03");
    trip = await advance(trip, "approve", "USR-tshabalala");
    const url = `http://safiri.test/api/trips/${trip.id}/export?format=itinerary`;
    const first = await exports.GET(new Request(url), params(trip.id));
    const second = await exports.GET(new Request(url), params(trip.id));
    assert.equal(first.status, 200);
    const contents = await first.text();
    assert.equal(await second.text(), contents);
    assert.match(contents, /DEMO ITINERARY/);
    assert.ok(contents.includes(trip.paymentRecord!.reference));
    assert.equal(networkCalls, 0);
  });
});

describe("Demo persistence across process restarts", () => {
  it("resumes a saved Lagos request at the CFO gate without losing the department decision", async () => {
    const dataFile = join(temporaryDirectory, "pending-finance.json");
    const run = async (source: string) => {
      const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--eval", `
        let networkCalls = 0, modelCalls = 0;
        globalThis.fetch = async () => { networkCalls++; throw new Error('Network forbidden'); };
        const { GLMClient } = require('./lib/llm/glm.ts');
        GLMClient.prototype.chat = async () => { modelCalls++; throw new Error('Model forbidden'); };
        ${source}
      `], {
        cwd: process.cwd(), env: { ...process.env, SAFIRI_DATA_FILE: dataFile },
        timeout: 15_000, maxBuffer: 1024 * 1024,
      });
      const result = JSON.parse(stdout.trim());
      assert.equal(result.networkCalls, 0);
      assert.equal(result.modelCalls, 0);
      return result;
    };
    const paused = await run(`
      (async () => {
        const { ensureBooted } = require('./lib/server/bootstrap.ts');
        const { db, verifyAuditChain } = require('./lib/db/store.ts');
        const { startTrip, advanceTrip } = require('./lib/pipeline/runner.ts');
        const { SCENARIOS } = require('./lib/pipeline/scenarios.ts');
        ensureBooted();
        const fixture = SCENARIOS.find(item => item.id === '02');
        let trip = await db.tx(() => startTrip(fixture.seedPrompt, {
          initiatorId: fixture.seedActorId, tripSeed: structuredClone(fixture.seedTrip),
        }));
        trip = await db.tx(() => advanceTrip(trip.id, 'approve', { actorId: 'USR-tshabalala' }));
        await db.flush();
        console.log(JSON.stringify({ trip, chain: verifyAuditChain(), networkCalls, modelCalls }));
      })().catch(error => { console.error(error.message); process.exit(1); });
    `);
    assert.equal(paused.trip.stage, "finance-approve");
    assert.equal(paused.trip.paymentRecord, undefined);
    assert.ok(paused.trip.bookings.every((item: { reference?: string }) => !item.reference));
    assert.equal(paused.trip.approvals.length, 1);
    assert.equal(paused.chain, -1);
    const resumed = await run(`
      (async () => {
        const { ensureBooted } = require('./lib/server/bootstrap.ts');
        const { db, verifyAuditChain } = require('./lib/db/store.ts');
        const { advanceTrip } = require('./lib/pipeline/runner.ts');
        ensureBooted();
        let trip = db.state.trips.find(item => item.id === ${JSON.stringify(paused.trip.id)});
        const restored = structuredClone(trip);
        trip = await db.tx(() => advanceTrip(trip.id, 'finance-approve', { actorId: 'USR-mandla' }));
        console.log(JSON.stringify({ restored, trip, chain: verifyAuditChain(), networkCalls, modelCalls,
          payments: db.state.auditLog.filter(item => item.subjectId === trip.id && item.action === 'payment:paid').length }));
      })().catch(error => { console.error(error.message); process.exit(1); });
    `);
    assert.deepEqual(resumed.restored, paused.trip, "restart preserves the workflow definition, decisions and active gate exactly");
    assert.equal(resumed.trip.stage, "done");
    assert.equal(resumed.trip.status, "booked");
    assert.equal(resumed.trip.approvals.length, 2);
    assert.deepEqual(resumed.trip.approvals[0], paused.trip.approvals[0]);
    assert.equal(resumed.trip.approvals[1].stepId, "finance-approve");
    assert.equal(resumed.trip.paymentRecord.chargedZar, paused.trip.totalZar);
    assert.equal(resumed.payments, 1);
    assert.equal(resumed.chain, -1);
  });

  it("loads and completes a saved trip whose cart predates offer, quote, source and VAT-rule fields", async () => {
    const dataFile = join(temporaryDirectory, "legacy-cart.json");
    const run = async (source: string, demoDate: string) => {
      const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--eval", source], {
        cwd: process.cwd(), env: { ...process.env, SAFIRI_DATA_FILE: dataFile, SAFIRI_DEMO_DATE: demoDate },
        timeout: 15_000, maxBuffer: 1024 * 1024,
      });
      return JSON.parse(stdout.trim());
    };
    const saved = await run(`
      (async () => {
        const { ensureBooted } = require('./lib/server/bootstrap.ts');
        const { db } = require('./lib/db/store.ts');
        const { startTrip, advanceTrip } = require('./lib/pipeline/runner.ts');
        ensureBooted();
        const trip = await db.tx(() => startTrip('Book a trip from Johannesburg to Cape Town for 2 travellers from 2030-09-17 to 2030-09-19.', { initiatorId: 'USR-sipho' }));
        const colleague = db.state.users.find(u => u.orgId === trip.orgId && /^USR-\\d+$/.test(u.id) && !u.deactivatedAt);
        await db.tx(() => advanceTrip(trip.id, 'update-brief', { actorId: 'USR-sipho', args: { travellerIds: ['USR-sipho', colleague.id], unnamedTravellers: 0 } }));
        await db.tx(() => advanceTrip(trip.id, 'confirm-plan', { actorId: 'USR-sipho' }));
        // Rewrite the cart into the shape older versions saved.
        await db.tx(() => {
          const t = db.state.trips.find(item => item.id === trip.id);
          for (const leg of t.bookings) {
            for (const key of ['offerId', 'quotedAt', 'quoteExpiresAt', 'source', 'vatCategory']) delete leg[key];
            for (const key of ['arrivalDate', 'departureAt', 'arrivalAt', 'departureTimeZone', 'arrivalTimeZone', 'checkIn', 'checkOut', 'timeZone', 'city']) delete leg.metadata[key];
            leg.vatZar = Math.round(leg.amountZar * 0.13);
            if (leg.kind === 'flight') leg.reference = leg.metadata.flightCode;
          }
        });
        await db.flush();
        console.log(JSON.stringify({ trip: db.state.trips.find(item => item.id === trip.id) }));
      })().catch(error => { console.error(error.message); process.exit(1); });
    `, "2026-09-15");
    assert.equal(saved.trip.stage, "approve");
    assert.ok(saved.trip.bookings.every((leg: Record<string, unknown>) => !("offerId" in leg) && !("source" in leg)));
    // Resumed much later: a legacy cart has no quote expiry, so it books as before.
    const resumed = await run(`
      (async () => {
        const { ensureBooted } = require('./lib/server/bootstrap.ts');
        const { db, verifyAuditChain } = require('./lib/db/store.ts');
        const { advanceTrip } = require('./lib/pipeline/runner.ts');
        ensureBooted();
        let trip = db.state.trips.find(item => item.id === ${JSON.stringify(saved.trip.id)});
        const approver = trip.approvalWorkflow.steps.find(step => step.key === 'approve').actorId;
        trip = await db.tx(() => advanceTrip(trip.id, 'approve', { actorId: approver }));
        const actions = db.state.auditLog.filter(item => item.subjectId === trip.id).map(item => item.action);
        console.log(JSON.stringify({ trip, actions, chain: verifyAuditChain() }));
      })().catch(error => { console.error(error.message); process.exit(1); });
    `, "2026-09-25");
    assert.equal(resumed.trip.stage, "done");
    assert.equal(resumed.trip.status, "booked");
    assert.equal(resumed.trip.paymentRecord.chargedZar, saved.trip.totalZar);
    assert.deepEqual(resumed.trip.bookings.map((leg: { vatZar: number }) => leg.vatZar), saved.trip.bookings.map((leg: { vatZar: number }) => leg.vatZar),
      "stored VAT on an existing record is not recomputed");
    assert.equal(resumed.actions.includes("pipeline:quotes:expired-requote"), false);
    assert.ok(resumed.actions.includes("booking:reserved"));
    assert.equal(resumed.chain, -1);
  });

  it("scenario dates and relative-date parsing do not drift with the system calendar", async () => {
    const { getDemoDate } = await import("../lib/server/config");
    const previousDate = process.env.SAFIRI_DEMO_DATE;
    try {
      for (const invalid of ["2026-02-30", "15/09/2026", "tomorrow"]) {
        process.env.SAFIRI_DEMO_DATE = invalid;
        assert.throws(() => getDemoDate(), /SAFIRI_DEMO_DATE/, "invalid presentation dates are rejected explicitly");
      }
    } finally {
      if (previousDate === undefined) delete process.env.SAFIRI_DEMO_DATE;
      else process.env.SAFIRI_DEMO_DATE = previousDate;
    }
    const readAt = async (systemDate: string) => {
      const source = `
        const { mock } = require('node:test');
        mock.timers.enable({ apis: ['Date'], now: new Date(${JSON.stringify(systemDate)}) });
        const { SCENARIOS } = require('./lib/pipeline/scenarios.ts');
        const { parseDemoBrief } = require('./lib/pipeline/demo.ts');
        const parsed = parseDemoBrief([{ role: 'user', content: 'From Johannesburg to Durban tomorrow, returning the same day.' }]);
        console.log(JSON.stringify({ scenarios: SCENARIOS, parsed }));
        mock.timers.reset();
      `;
      const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--eval", source], {
        cwd: process.cwd(), env: { ...process.env, SAFIRI_DATA_FILE: ":memory:", SAFIRI_DEMO_DATE: "2026-09-15" },
        timeout: 15_000, maxBuffer: 1024 * 1024,
      });
      return JSON.parse(stdout.trim());
    };
    const first = await readAt("2027-02-01T10:00:00Z");
    const second = await readAt("2032-11-30T22:00:00Z");
    assert.deepEqual(second, first, "the demo calendar, prompts and chosen travel dates remain fixed across restarts");
    assert.equal(first.parsed.brief.startDate.slice(0, 10), "2026-09-16");
  });

  it("recovers a booked trip, its payment, audit chain and next ID", async () => {
    const dataFile = join(temporaryDirectory, "restart-demo.json");
    const env = { ...process.env, SAFIRI_DATA_FILE: dataFile };
    const run = async (source: string) => {
      const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--eval", source], {
        cwd: process.cwd(), env, timeout: 15_000, maxBuffer: 1024 * 1024,
      });
      return JSON.parse(stdout.trim());
    };
    const first = await run(`
      (async () => {
        const { ensureBooted } = require('./lib/server/bootstrap.ts');
        const { db, newId, verifyAuditChain } = require('./lib/db/store.ts');
        const { startTrip, advanceTrip } = require('./lib/pipeline/runner.ts');
        const { SCENARIOS } = require('./lib/pipeline/scenarios.ts');
        ensureBooted();
        const fixture = SCENARIOS[0];
        const trip = await db.tx(() => startTrip(fixture.seedPrompt, {
          initiatorId: fixture.seedActorId,
          tripSeed: structuredClone(fixture.seedTrip),
        }));
        await db.tx(() => advanceTrip(trip.id, 'confirm-booking', { actorId: 'USR-sipho' }));
        const reservedId = newId('TASK');
        await db.flush();
        console.log(JSON.stringify({ id: trip.id, payment: trip.paymentRecord, reservedId, auditCount: db.state.auditLog.length, chain: verifyAuditChain() }));
      })().catch(error => { console.error(error.message); process.exit(1); });
    `);
    const recovered = await run(`
      const { ensureBooted } = require('./lib/server/bootstrap.ts');
      const { db, newId, verifyAuditChain } = require('./lib/db/store.ts');
      ensureBooted();
      const trip = db.state.trips.find(t => t.id === ${JSON.stringify(first.id)});
      console.log(JSON.stringify({ trip, nextId: newId('TASK'), auditCount: db.state.auditLog.length, chain: verifyAuditChain() }));
    `);
    assert.ok(recovered.trip, "a fresh process recovers the previously saved trip");
    assert.equal(recovered.trip.stage, "done");
    assert.deepEqual(recovered.trip.paymentRecord, first.payment);
    assert.equal(recovered.auditCount, first.auditCount);
    assert.equal(first.chain, -1);
    assert.equal(recovered.chain, -1);
    assert.ok(Number(recovered.nextId.split("-").at(-1)) > Number(first.reservedId.split("-").at(-1)), "generated IDs never rewind after a restart");
  });
});
