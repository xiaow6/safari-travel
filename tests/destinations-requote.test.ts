/**
 * Round 4 of offers & policy: trip.policy kept current, restricted
 * destinations (R13), inventory depth with B-BBEE on every supplier, the
 * owner's re-quote of lapsed quotes, and the clarify / search access fixes.
 * In-memory store, network blocked, demo mode unless a test says otherwise.
 */
import { strict as assert } from "node:assert";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let policy: typeof import("../lib/policy");
let tools: typeof import("../lib/agents/tools");
let providers: typeof import("../lib/providers");
let demoInventory: typeof import("../lib/providers/demo/inventory");
let gen: typeof import("../lib/agents/inventory-gen");
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let config: typeof import("../lib/server/config");
let loginRoute: typeof import("../app/api/auth/login/route");
let destinationsRoute: typeof import("../app/api/admin/destinations/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let clarifyRoute: typeof import("../app/api/trips/[id]/clarify/route");
let cartRoute: typeof import("../app/api/trips/[id]/cart/route");
let flightsRoute: typeof import("../app/api/inventory/flights/route");
let hotelsRoute: typeof import("../app/api/inventory/hotels/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const ADMIN = "USR-dest-admin";
const passwords = new Map<string, string>();
const HOUR = 3_600_000;

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Destination / requote tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  policy = await import("../lib/policy");
  tools = await import("../lib/agents/tools");
  providers = await import("../lib/providers");
  demoInventory = await import("../lib/providers/demo/inventory");
  gen = await import("../lib/agents/inventory-gen");
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  config = await import("../lib/server/config");
  loginRoute = await import("../app/api/auth/login/route");
  destinationsRoute = await import("../app/api/admin/destinations/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  clarifyRoute = await import("../app/api/trips/[id]/clarify/route");
  cartRoute = await import("../app/api/trips/[id]/cart/route");
  flightsRoute = await import("../app/api/inventory/flights/route");
  hotelsRoute = await import("../app/api/inventory/hotels/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  providers.setProviderClock();
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  const orgId = store.db.state.users.find((u) => u.id === "USR-sipho")!.orgId;
  const admin: User = { id: ADMIN, orgId, role: "admin", tier: 3, email: "dest-admin@example.test", firstName: "Dest", lastName: "Admin", department: "Operations", costCentreId: "CC-OPS-HR-2026" };
  store.db.state.users.push(admin);
  for (const userId of [ADMIN, "USR-sipho", "USR-tshabalala"]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

afterEach(() => providers.setProviderClock());

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "no network requests");
});

const tx = <T>(fn: () => Promise<T> | T) => store.db.tx(fn);
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const fixture = (id: string) => scenarios.find((s) => s.id === id)!;
const orgOf = () => store.db.state.organizations.find((o) => o.id === store.db.state.users.find((u) => u.id === "USR-sipho")!.orgId)!;
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function start(id: string, seedTrip?: Record<string, unknown>): Promise<Trip> {
  const f = fixture(id);
  return tx(() => runner.startTrip(f.seedPrompt, {
    initiatorId: f.seedActorId,
    pipeline: f.pipeline,
    tripSeed: structuredClone(seedTrip ?? f.seedTrip) as Partial<Trip>,
  }));
}

/** Scenario 02's cart with one price changed: not the fixture, so no fixture reason, and it waits at plan. */
function edited02(): Record<string, unknown> {
  const seedTrip = structuredClone(fixture("02").seedTrip!) as { bookings: Array<{ amountZar: number }> };
  seedTrip.bookings[1].amountZar += 100;
  return seedTrip;
}

async function login(userId: string): Promise<string> {
  const user = store.db.state.users.find((u) => u.id === userId)!;
  const response = await loginRoute.POST(new Request("http://safiri.test/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email, password: passwords.get(userId) }),
  }));
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie")!.split(";")[0];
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

function setDestinations(destinations: Array<Record<string, unknown>>) {
  const parsed = policy.parseRestrictedDestinations({ destinations });
  assert.ok(parsed.ok, JSON.stringify(parsed));
  orgOf().restrictedDestinations = parsed.ok ? parsed.policy : undefined;
}

describe("trip.policy: the current cart against policy", () => {
  it("is stored at start, matches the cart evaluation and the submission record", async () => {
    const trip = await start("03");
    assert.equal(trip.stage, "approve");
    assert.equal(trip.totalZar, 29_860, "scenario 03 total unchanged");
    const state = tripOf(trip.id).policy!;
    assert.ok(state, "trip.policy is set");
    assert.equal(state.totalZar, 29_860);
    assert.equal(state.outcome, "within");
    assert.equal(state.justificationRequired, false);
    assert.equal(state.destination, null);
    assert.deepEqual(state.results, policy.evaluateTripPolicy(tripOf(trip.id))!.results);
    assert.equal(state.outcome, tripOf(trip.id).policyAtSubmission!.outcome);
  });

  it("an out-of-policy plan says a reason is needed; a cart change refreshes it", async () => {
    const trip = await start("02", edited02());
    assert.equal(trip.stage, "plan");
    const before = tripOf(trip.id).policy!;
    assert.notEqual(before.outcome, "within");
    assert.equal(before.justificationRequired, true);
    assert.deepEqual(before.results, trip.submissionHold!.results);

    const put = await read(await cartRoute.PUT(jsonRequest(`/api/trips/${trip.id}/cart`, "PUT", {
      kind: "hotel", booking: { kind: "hotel", vendor: "Lagos Continental", amountZar: 4_000, metadata: { nights: 2, bee: 3 } },
    }), params(trip.id)));
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const after = tripOf(trip.id).policy!;
    assert.equal(after.totalZar, tripOf(trip.id).totalZar);
    assert.equal(after.totalZar, before.totalZar - 8_520 + 4_000);
    assert.deepEqual(after.results, policy.evaluateTripPolicy(tripOf(trip.id))!.results);
  });

  it("is not part of the traveller view", async () => {
    const { travellerTripView } = await import("../lib/auth/trip-view");
    const trip = tripOf((await start("03")).id);
    const reader = store.db.state.users.find((u) => u.id === trip.travellerIds[1])!;
    const view = travellerTripView(reader, trip) as Record<string, unknown>;
    for (const key of ["policy", "policyAtSubmission", "submissionHold", "policyJustification"]) assert.equal(key in view, false, key);
  });
});

describe("restricted destinations (R13)", () => {
  it("validates admin input; a city row wins over its country's row", () => {
    const ok = policy.parseRestrictedDestinations({ destinations: [
      { code: "los", level: "blocked", note: "Security advisory in force." },
      { code: "ZA", level: "extra-approval", note: "Domestic trips need extra sign-off.", advisory: null },
      { code: "CPT", level: "advisory", note: "Load-shedding.", advisory: "Confirm the hotel has backup power." },
    ] });
    assert.ok(ok.ok);
    assert.deepEqual(ok.ok && ok.policy.destinations.map((d) => d.code), ["LOS", "ZA", "CPT"]);
    const list = ok.ok ? ok.policy : null;
    assert.equal(policy.destinationNotice(list, "Cape Town")?.level, "advisory");
    assert.equal(policy.destinationNotice(list, "Cape Town")?.advisory, "Confirm the hotel has backup power.");
    assert.deepEqual(policy.destinationNotice(list, "Durban"), { code: "ZA", scope: "country", level: "extra-approval", note: "Domestic trips need extra sign-off.", advisory: null, city: "DUR", country: "ZA" });
    assert.equal(policy.destinationNotice(list, "London"), null);
    const bad: unknown[] = [
      [],
      { destinations: [], extra: 1 },
      { destinations: [{ code: "XXX", level: "blocked", note: "n" }] },
      { destinations: [{ code: "LOS", level: "forbidden", note: "n" }] },
      { destinations: [{ code: "LOS", level: "blocked", note: "  " }] },
      { destinations: [{ code: "LOS", level: "blocked", note: "n" }, { code: "los", level: "advisory", note: "n" }] },
      { destinations: [{ code: "LOS", level: "blocked", note: "n", advisory: 5 }] },
      { destinations: [{ code: "LOS", level: "blocked", note: "n", colour: "red" }] },
    ];
    for (const body of bad) assert.equal(policy.parseRestrictedDestinations(body).ok, false, JSON.stringify(body));
  });

  it("admin API: admin only, audited once per change, applies to new submissions only", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const admin = await login(ADMIN);
    const employee = await login("USR-sipho");
    const url = "/api/admin/destinations";
    const list = { destinations: [
      { code: "ZA", level: "extra-approval", note: "South African travel needs a second approval this quarter." },
      { code: "CPT", level: "advisory", note: "Load-shedding in the Western Cape.", advisory: "Confirm the hotel has backup power." },
    ] };
    assert.equal((await destinationsRoute.GET(jsonRequest(url, "GET", undefined, employee))).status, 403);
    assert.equal((await destinationsRoute.PUT(jsonRequest(url, "PUT", list, employee))).status, 403);
    const empty = await read(await destinationsRoute.GET(jsonRequest(url, "GET", undefined, admin)));
    assert.equal(empty.status, 200);
    assert.deepEqual([empty.body.configured, empty.body.destinations], [false, []]);

    process.env.SAFIRI_AUTH_MODE = "";
    delete process.env.SAFIRI_AUTH_MODE;
    const submittedBefore = await start("03");
    assert.equal(submittedBefore.approvalWorkflow?.kind, "single");
    process.env.SAFIRI_AUTH_MODE = "required";

    const put = await read(await destinationsRoute.PUT(jsonRequest(url, "PUT", list, admin)));
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.changed, true);
    assert.equal(put.body.updatedBy, ADMIN);
    assert.deepEqual(put.body.destinations.map((d: Record<string, unknown>) => [d.code, d.scope, d.name, d.advisory]), [
      ["ZA", "country", "ZA", null],
      ["CPT", "city", "Cape Town", "Confirm the hotel has backup power."],
    ]);
    const audit = () => store.db.state.auditLog.filter((e) => e.action === "admin:destinations:update");
    assert.equal(audit().length, 1);
    assert.equal(audit()[0].actorId, ADMIN);
    assert.deepEqual((audit()[0].payload.added as Array<{ code: string }>).map((d) => d.code), ["ZA", "CPT"]);
    const again = await read(await destinationsRoute.PUT(jsonRequest(url, "PUT", list, admin)));
    assert.equal(again.body.changed, false);
    assert.equal(audit().length, 1, "no change, no audit entry");
    assert.equal((await destinationsRoute.PUT(jsonRequest(url, "PUT", { destinations: [{ code: "ZZZ", level: "blocked", note: "n" }] }, admin))).status, 400);

    // The trip submitted before the change keeps its route and shows no notice.
    assert.equal(tripOf(submittedBefore.id).approvalWorkflow?.kind, "single");
    assert.equal(policy.destinationNoticeForTrip(tripOf(submittedBefore.id)), null);
    assert.equal(tripOf(submittedBefore.id).policyAtSubmission?.restrictedDestinations, null);

    const cleared = await read(await destinationsRoute.PUT(jsonRequest(url, "PUT", { destinations: [] }, admin)));
    assert.equal(cleared.body.configured, false);
    assert.equal(orgOf().restrictedDestinations, undefined);
    assert.equal(audit().length, 2);
  });

  it("blocked: the trip waits at plan with destination_blocked and confirm-plan is refused with 409", async () => {
    setDestinations([{ code: "NG", level: "blocked", note: "Travel to Nigeria is suspended." }]);
    const trip = await start("02");
    assert.equal(trip.stage, "plan", "a blocked trip is not submitted, even with the fixture's reason");
    assert.equal(trip.submissionHold?.code, "destination_blocked");
    assert.equal(trip.submissionHold?.destination?.code, "NG");
    assert.equal(tripOf(trip.id).policy?.destination?.level, "blocked");
    const before = structuredClone(tripOf(trip.id));
    const refused = await advance(trip.id, { opKey: "confirm-plan", actorId: trip.ownerId, justification: "Speaking at the AfCFTA conference in Lagos." });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "destination_blocked");
    assert.equal(refused.body.destination.note, "Travel to Nigeria is suspended.");
    assert.deepEqual(tripOf(trip.id), before, "a refused submission changes nothing");
  });

  it("extra approval: the route becomes dual whatever the amount; the note reaches the trip", async () => {
    setDestinations([{ code: "ZA", level: "extra-approval", note: "Second approval required.", advisory: "Book hotels with backup power." }]);
    const trip = tripOf((await start("03")).id);
    assert.equal(trip.stage, "approve");
    assert.equal(trip.approvalWorkflow?.kind, "dual");
    assert.deepEqual(trip.approvalWorkflow?.steps.map((s) => s.key), ["approve", "finance-approve"]);
    assert.equal(trip.policy?.destination?.level, "extra-approval");
    assert.equal(trip.policy?.destination?.advisory, "Book hotels with backup power.");
    assert.equal(trip.policyAtSubmission?.destination?.code, "ZA");
    assert.ok(store.db.state.auditLog.some((e) => e.subjectId === trip.id && e.action === "policy:destination:extra-approval"));

    // A city's advisory row wins over the country's extra-approval row.
    setDestinations([
      { code: "ZA", level: "extra-approval", note: "Second approval required." },
      { code: "CPT", level: "advisory", note: "Load-shedding.", advisory: "Confirm backup power." },
    ]);
    const cpt = tripOf((await start("03")).id);
    assert.equal(cpt.approvalWorkflow?.kind, "single");
    assert.equal(cpt.policy?.destination?.level, "advisory");
  });

  it("search offers carry the destination notice and advisory", async () => {
    setDestinations([{ code: "CPT", level: "advisory", note: "Load-shedding.", advisory: "Confirm the hotel has backup power." }]);
    const trip = await start("03");
    const hotels = await tools.callTool("search_hotels", { city: "CPT", checkIn: "2026-09-22", checkOut: "2026-09-24", rooms: 1 }, { actorId: trip.ownerId, tripId: trip.id });
    assert.ok(hotels.ok);
    for (const hotel of (hotels.result as { hotels: Array<{ destination: { advisory: string } | null }> }).hotels) {
      assert.equal(hotel.destination?.advisory, "Confirm the hotel has backup power.");
    }
    const flights = await tools.callTool("search_flights", { from: "CPT", to: "JNB", date: "2026-09-24" }, { actorId: trip.ownerId, tripId: trip.id });
    for (const fare of (flights.result as { fares: Array<{ destination: unknown }> }).fares) assert.equal(fare.destination, null, "Johannesburg is not listed");
  });
});

describe("inventory depth", () => {
  const provider = () => demoInventory.createDemoInventoryProvider({ now: () => Date.parse("2026-09-15T09:00:00Z") });
  const DATE = "2026-09-22";

  it("every served route has at least three fares per cabin, every supplier rated, at different prices", async () => {
    const travel = provider();
    let routes = 0;
    for (const a of gen.CITIES) for (const b of gen.CITIES) {
      if (a.iata === b.iata) continue;
      for (const cabin of ["eco", "premium-eco", "biz"] as const) {
        const { offers } = await travel.searchFlights({ origin: a.iata, destination: b.iata, passengers: 1, cabin, departureDate: DATE });
        if (offers.length === 0) continue;
        routes += 1;
        assert.ok(offers.length >= demoInventory.MIN_OPTIONS, `${a.iata}-${b.iata} ${cabin}: ${offers.length}`);
        assert.ok(offers.every((o) => o.bbeeLevel !== undefined), `${a.iata}-${b.iata} ${cabin}: unrated carrier`);
        assert.ok(new Set(offers.map((o) => o.totalForPaxZar)).size >= 2, `${a.iata}-${b.iata} ${cabin}: one price only`);
        assert.equal(new Set(offers.map((o) => o.offerId)).size, offers.length);
      }
    }
    assert.ok(routes > 1_000);
    for (const city of gen.CITIES) {
      const { offers } = await travel.searchHotels({ city: city.iata, checkIn: DATE, checkOut: "2026-09-24", rooms: 1 });
      assert.ok(offers.length >= demoInventory.MIN_OPTIONS, `${city.iata}: ${offers.length} hotels`);
      assert.ok(offers.every((o) => o.bbeeLevel !== undefined), `${city.iata}: unrated hotel`);
    }
  });

  it("formerly single-option routes keep their first fare and gain choices with different policy outcomes", async () => {
    const travel = provider();
    const ctx = { travellerTier: 2, budgetRemainingZar: 1e9 };
    for (const [from, to, cabin, first] of [["JNB", "DUR", "eco", "FA204"], ["DUR", "JNB", "eco", "FA245"], ["JNB", "LOS", "biz", "SA60"], ["LOS", "JNB", "biz", "SA61"], ["JNB", "LOS", "eco", "KQ761"]] as const) {
      const { offers } = await travel.searchFlights({ origin: from, destination: to, passengers: 1, cabin, departureDate: DATE });
      assert.equal(offers[0].flightCode, first, `${from}-${to} ${cabin}: the curated fare stays first`);
      assert.ok(offers.length >= 3);
      // The latest departure is still the curated one, so a demo return pick does not change.
      assert.equal([...offers].sort((x, y) => y.depTime.localeCompare(x.depTime))[0].flightCode, first);
      if (cabin === "eco" && to !== "LOS") {
        const outcomes = new Set(offers.map((o) => policy.evaluateOption(policy.itemFromFlightOffer(o), [], ctx).outcome));
        assert.ok(outcomes.size >= 2, `${from}-${to}: options differ in policy outcome`);
      }
    }
    for (const city of ["JNB", "LOS"]) {
      const { offers } = await travel.searchHotels({ city, checkIn: DATE, checkOut: "2026-09-24", rooms: 1 });
      assert.ok(offers.length >= 3, city);
    }
    const jnbCpt = await travel.searchFlights({ origin: "JNB", destination: "CPT", passengers: 5, cabin: "eco", departureDate: DATE });
    assert.deepEqual(jnbCpt.offers.map((o) => o.flightCode), ["FA213", "SA325", "JE173"], "a route with three curated fares is unchanged");
  });

  it("scenario bookings carry the supplier's B-BBEE level and keep their totals", async () => {
    const totals: Record<string, number> = { "01": 1_840, "02": 41_240, "03": 29_860, "04": 117_400, "05": 7_280 };
    for (const [id, total] of Object.entries(totals)) {
      const legs = (fixture(id).seedTrip as { bookings: Array<{ amountZar: number; metadata: Record<string, unknown> }> }).bookings;
      assert.equal(legs.reduce((s, l) => s + l.amountZar, 0), total, `scenario ${id} total`);
      for (const leg of legs) assert.ok([1, 2, 3, 4].includes(leg.metadata.bee as number), `scenario ${id}: ${JSON.stringify(leg)}`);
    }
    const trip = await start("03");
    assert.ok(tripOf(trip.id).bookings.every((b) => typeof b.metadata.bee === "number"), "the level is stored on the trip's legs");

    // Booked and paid, the spend report computes the preferred-supplier share from the stored levels.
    const booked = await advance(trip.id, { opKey: "approve", actorId: trip.approvalWorkflow!.steps[0].actorId, expectedStage: "approve" });
    assert.equal(booked.status, 200, JSON.stringify(booked.body));
    assert.equal(tripOf(trip.id).status, "booked");
    const { buildSummary, defaultPeriod } = await import("../lib/reports/summary");
    const report = buildSummary(store.db.state, tripOf(trip.id).orgId, defaultPeriod(Date.parse(tripOf(trip.id).paymentRecord!.settledAt)));
    assert.equal(report.bbee.unknownLevelSpendZar, 0);
    assert.deepEqual(report.bbee.suppliersWithoutLevel, []);
    assert.equal(typeof report.bbee.preferredSpendShare, "number");
  });
});

describe("owner's re-quote and quote expiry under the fixed demo clock", () => {
  async function plannedTrip(): Promise<Trip> {
    const response = await read(await startRoute.POST(jsonRequest("/api/trips/start", "POST", {
      prompt: "Go from Johannesburg to Cape Town on 2026-09-22 and return on 2026-09-24.",
    })));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    // A typed request waits at plan; the owner submits it.
    assert.equal(response.body.trip.stage, "plan");
    const submitted = await advance(response.body.trip.id, { opKey: "confirm-plan", actorId: response.body.trip.ownerId });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    return tripOf(response.body.trip.id);
  }

  it("refuses when nothing has expired; after expiry the owner refreshes quotes at the approval gate", async () => {
    const trip = await plannedTrip();
    assert.equal(trip.stage, "approve");
    const quoted = trip.bookings.filter((b) => b.offerId);
    assert.ok(quoted.length >= 2, "the planned cart is built from offers");

    const early = await advance(trip.id, { opKey: "requote", actorId: trip.ownerId });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, "no_expired_quotes");

    // Move the providers' clock past the quotes' expiry; the demo calendar itself is fixed.
    const businessNow = config.getDemoNow().getTime();
    providers.setProviderClock(() => businessNow + 25 * HOUR);
    const expiredIds = quoted.map((b) => b.offerId);
    assert.deepEqual(
      (await import("../lib/providers/requote")).expiredQuoteLegs(trip).length,
      quoted.length,
      "every quote has lapsed under the injected clock",
    );

    const approver = trip.approvalWorkflow!.steps[0].actorId;
    const byApprover = await advance(trip.id, { opKey: "requote", actorId: approver });
    assert.equal(byApprover.status, 403, "only the owner re-quotes");

    const before = structuredClone(tripOf(trip.id));
    const refreshed = await advance(trip.id, { opKey: "requote", actorId: trip.ownerId, expectedStage: "approve" });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    const after = tripOf(trip.id);
    assert.equal(after.stage, "approve", "the trip stays at its stage");
    assert.deepEqual(after.approvals, before.approvals);
    assert.deepEqual(after.approvalWorkflow, before.approvalWorkflow);
    const fresh = after.bookings.filter((b) => b.offerId);
    assert.equal(fresh.length, quoted.length);
    for (const [i, leg] of fresh.entries()) {
      assert.notEqual(leg.offerId, expiredIds[i]);
      assert.equal(leg.vendor, quoted[i].vendor, "same supplier");
      assert.ok(Date.parse(leg.quoteExpiresAt!) > businessNow + 25 * HOUR);
    }
    assert.equal(after.totalZar, after.bookings.reduce((s, b) => s + b.amountZar, 0));
    assert.equal(after.policy?.totalZar, after.totalZar);
    assert.ok(fresh.every((leg) => after.issuedOffers?.some((o) => o.offerId === leg.offerId)), "new offers are issued to the trip");
    const audit = store.db.state.auditLog.findLast((e) => e.subjectId === trip.id && e.action === "stage:approve:requote");
    assert.equal(audit?.actorId, trip.ownerId);
    assert.equal((audit?.payload.legs as unknown[]).length, quoted.length);

    const repeat = await advance(trip.id, { opKey: "requote", actorId: trip.ownerId });
    assert.equal(repeat.body.code, "no_expired_quotes", "fresh quotes are not refreshed again");
  });

  it("is not an operation of the search or later stages", async () => {
    const trip = await start("03");
    await advance(trip.id, { opKey: "approve", actorId: trip.approvalWorkflow!.steps[0].actorId });
    assert.notEqual(tripOf(trip.id).stage, "approve");
    const refused = await advance(trip.id, { opKey: "requote", actorId: trip.ownerId });
    assert.equal(refused.status, 409);
  });
});

describe("clarify and search access", () => {
  it("clarify on a trip that is not waiting for an answer is 409 not_awaiting_clarification", async () => {
    const trip = await start("03");
    const response = await read(await clarifyRoute.POST(jsonRequest(`/api/trips/${trip.id}/clarify`, "POST", { reply: "Tomorrow" }), params(trip.id)));
    assert.equal(response.status, 409);
    assert.equal(response.body.code, "not_awaiting_clarification");
    const missing = await read(await clarifyRoute.POST(jsonRequest("/api/trips/TRIP-none/clarify", "POST", { reply: "Tomorrow" }), params("TRIP-none")));
    assert.equal(missing.status, 404);
  });

  it("a search that records offers on a trip needs the right to operate it", async () => {
    const trip = await start("03");
    process.env.SAFIRI_AUTH_MODE = "required";
    const owner = await login("USR-sipho");
    const approver = await login(trip.approvalWorkflow!.steps[0].actorId);
    const flights = (tripId: string | null, cookie: string) => flightsRoute.GET(jsonRequest(`/api/inventory/flights?from=JNB&to=CPT&date=2026-09-22${tripId ? `&tripId=${tripId}` : ""}`, "GET", undefined, cookie));
    const hotels = (tripId: string, cookie: string) => hotelsRoute.GET(jsonRequest(`/api/inventory/hotels?city=CPT&checkIn=2026-09-22&checkOut=2026-09-24&tripId=${tripId}`, "GET", undefined, cookie));
    const issued = tripOf(trip.id).issuedOffers?.length ?? 0;
    assert.equal((await flights(trip.id, approver)).status, 403, "the approver can read the trip but not add offers to it");
    assert.equal((await hotels(trip.id, approver)).status, 403);
    assert.equal(tripOf(trip.id).issuedOffers?.length ?? 0, issued);
    assert.equal((await flights(null, approver)).status, 200, "searching without a trip is open");
    assert.equal((await flights(trip.id, owner)).status, 200);
    assert.ok((tripOf(trip.id).issuedOffers?.length ?? 0) > issued);
  });
});

describe("round 11 Y3: a route nobody can decide says why", () => {
  it("the department head's own two-step request names the conflict and the setting to change", async () => {
    setDestinations([{ code: "NG", level: "extra-approval", note: "Security review for Nigeria." }]);
    process.env.SAFIRI_AUTH_MODE = "required";
    try {
      const trip = await tx(() => runner.startTrip("Fly me from Johannesburg to Lagos on 2026-10-06, returning 2026-10-07, for a client meeting.", { initiatorId: "USR-tshabalala" }));
      assert.equal(trip.stage, "plan");
      const { ApprovalConflictError } = await import("../lib/pipeline/approval");
      const { ApprovalRoutingError } = await import("../lib/org/approval-policy");
      await assert.rejects(
        tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: "USR-tshabalala", justification: "Client meeting in Lagos, needed." })),
        (error: InstanceType<typeof ApprovalConflictError>) => {
          assert.ok(error instanceof ApprovalRoutingError, "still a routing failure: 409 approval_routing_unresolved");
          assert.equal(error.code, "approval_routing_unresolved");
          assert.equal(error.reason, "conflict_no_approver");
          assert.equal(error.stage, "approve");
          assert.equal(error.userMessage, "You are the department head for Risk & Compliance, so you cannot decide your own request. You have no manager in Safiri, and the finance approver, Mandla Pieterse, already decides step two as CFO. Ask an administrator to name another approver for step one.");
          assert.match(error.adminAction, /^Approval settings: name another department head for Risk & Compliance \(Department heads\), or set Lerato Tshabalala's manager \(People\)/);
          assert.doesNotMatch(error.userMessage, /no approver is set up|USR-/);
          return true;
        },
      );
      assert.equal(tripOf(trip.id).stage, "plan", "nothing was submitted");

      // Through the route: the 409 body carries the reason the Hub and trip page show.
      const cookie = await login("USR-tshabalala");
      const refused = await advance(trip.id, { opKey: "confirm-plan", expectedStage: "plan", justification: "Client meeting in Lagos, needed." }, cookie);
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, "approval_routing_unresolved");
      assert.equal(refused.body.reason, "conflict_no_approver");
      assert.match(refused.body.userMessage, /^You are the department head for Risk & Compliance/);
      assert.match(refused.body.adminAction, /^Approval settings: /);
    } finally {
      delete process.env.SAFIRI_AUTH_MODE;
    }
  });
});
