/**
 * Option-level policy results, out-of-policy justification and server-issued
 * offers in the cart. Real route handlers, in-memory store, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { Trip } from "../lib/db/schema";
import type { PolicyEvaluation, PolicyRuleResult } from "../lib/policy";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let policy: typeof import("../lib/policy");
let issued: typeof import("../lib/providers/issued");
let tools: typeof import("../lib/agents/tools");
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let cartRoute: typeof import("../app/api/trips/[id]/cart/route");
let flightsRoute: typeof import("../app/api/inventory/flights/route");
let hotelsRoute: typeof import("../app/api/inventory/hotels/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Offer/policy tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  policy = await import("../lib/policy");
  issued = await import("../lib/providers/issued");
  tools = await import("../lib/agents/tools");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  cartRoute = await import("../app/api/trips/[id]/cart/route");
  flightsRoute = await import("../app/api/inventory/flights/route");
  hotelsRoute = await import("../app/api/inventory/hotels/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  for (const userId of ["USR-sipho", "USR-tshabalala"]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "no network requests");
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;

function request(body?: unknown, opts: { cookie?: string; method?: string; url?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request(opts.url ?? "http://safiri.test/api", {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response: Response): Promise<{ status: number; body: Record<string, unknown> }> {
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: { text } }; }
}

async function login(userId: string): Promise<string> {
  const user = store.db.state.users.find((u) => u.id === userId)!;
  const response = await loginRoute.POST(request({ email: user.email, password: passwords.get(userId) }));
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

async function startScenario(id: string, cookie?: string, extra: Record<string, unknown> = {}): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === id)!;
  const { status, body } = await read(await startRoute.POST(request({
    prompt: fixture.seedPrompt,
    ...(cookie ? {} : { actorId: fixture.seedActorId }),
    pipeline: fixture.pipeline,
    tripSeed: structuredClone(fixture.seedTrip),
    ...extra,
  }, { cookie })));
  assert.equal(status, 200, JSON.stringify(body));
  return body.trip as Trip;
}

/**
 * The state a trip is in before the traveller submits it: at PLAN with a cart
 * and no approval route. (The runner auto-submits a planned cart today; see
 * the runner change listed in docs for holding out-of-policy carts here.)
 */
function backToPlan(tripId: string) {
  const trip = tripOf(tripId);
  trip.stage = "plan";
  trip.status = "draft" as Trip["status"];
  trip.approvals = [];
  delete trip.approvalWorkflow;
}

type Fare = { offerId: string; from: string; to: string; carrier: string; totalForPaxZar: number; quoteExpiresAt: string; policy: (PolicyEvaluation & { projectedTotalZar: number }) | null };
type Hotel = { offerId: string; name: string; totalForStayZar: number; policy: (PolicyEvaluation & { projectedTotalZar: number }) | null };

async function searchFlights(trip: Trip, cookie?: string, tripId: string | null = trip.id) {
  const flight = trip.bookings.find((b) => b.kind === "flight");
  const from = String(flight?.metadata.from ?? "JNB");
  const to = String(flight?.metadata.to ?? "CPT");
  const date = String(flight?.metadata.date ?? trip.startDate.slice(0, 10));
  const pax = trip.travellerIds.length;
  const url = `http://safiri.test/api/inventory/flights?from=${from}&to=${to}&pax=${pax}&date=${date}${tripId ? `&tripId=${tripId}` : ""}`;
  const { status, body } = await read(await flightsRoute.GET(request(undefined, { cookie, url })));
  assert.equal(status, 200, JSON.stringify(body));
  return (body as { fares: Fare[] }).fares;
}

async function searchHotels(trip: Trip, cookie?: string) {
  const url = `http://safiri.test/api/inventory/hotels?city=CPT&rooms=${trip.travellerIds.length}&checkIn=${trip.startDate.slice(0, 10)}&checkOut=${trip.endDate.slice(0, 10)}&tripId=${trip.id}`;
  const { status, body } = await read(await hotelsRoute.GET(request(undefined, { cookie, url })));
  assert.equal(status, 200, JSON.stringify(body));
  return (body as { hotels: Hotel[] }).hotels;
}

const putCart = async (tripId: string, body: unknown, cookie?: string) =>
  read(await cartRoute.PUT(request(body, { cookie, method: "PUT" }), params(tripId)));

const tripRules = (results: PolicyRuleResult[]) => results.filter((r) => r.ruleId === "R01-budget" || r.ruleId === "R02-tier-cap");

describe("option-level policy results", () => {
  it("every search option carries per-rule results; the chosen one matches the cart verdict", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const cookie = await login("USR-sipho");
    const trip = await startScenario("03", cookie);
    const fares = await searchFlights(trip, cookie);
    assert.ok(fares.length >= 3);
    for (const fare of fares) {
      assert.ok(fare.policy, "trip searches carry policy");
      assert.ok(["within", "over", "approval-required"].includes(fare.policy.outcome));
      for (const id of ["R01-budget", "R02-tier-cap", "R03-class", "R04-bee"]) {
        const result: PolicyRuleResult | undefined = fare.policy.results.find((r) => r.ruleId === id);
        assert.ok(result, `${id} on ${fare.offerId}`);
        assert.equal(typeof result.message, "string");
        assert.equal(result.overByZar === null || (result.outcome === "over" && result.overByZar > 0), true);
      }
    }
    const hotels = await searchHotels(trip, cookie);
    assert.ok(hotels.every((h) => h.policy?.results.some((r) => r.ruleId === "R06-hotel-band")));

    // Choose each fare in turn: what the option showed is what the cart is judged.
    for (const fare of fares.slice(0, 4)) {
      const put = await putCart(trip.id, { kind: "flight", booking: { offerId: fare.offerId } }, cookie);
      assert.equal(put.status, 200, JSON.stringify(put.body));
      const saved = tripOf(trip.id);
      assert.equal(saved.totalZar, fare.policy!.projectedTotalZar);
      const submitted = policy.evaluateTripPolicy(saved)!;
      assert.equal(submitted.outcome, fare.policy!.outcome, fare.offerId);
      assert.deepEqual(tripRules(submitted.results), tripRules(fare.policy!.results));
      const tool = await tools.callTool("evaluate_policy", { travellerId: saved.ownerId, costCentreId: saved.costCentreId, totalZar: 1 }, { actorId: "test", tripId: saved.id });
      assert.equal((tool.result as { outcome: string }).outcome, submitted.outcome, "evaluate_policy uses the same rules");
      assert.equal((tool.result as { totalZar: number }).totalZar, saved.totalZar, "the tool judges the cart, not the passed total");
    }
  });

  it("a search without a trip has policy for the signed-in user, or none in demo mode", async () => {
    const demoTrip = await startScenario("03");
    const anonymous = await searchFlights(demoTrip, undefined, null);
    assert.ok(anonymous.every((fare) => fare.policy === null));
    process.env.SAFIRI_AUTH_MODE = "required";
    const cookie = await login("USR-sipho");
    const signedIn = await searchFlights(demoTrip, cookie, null);
    assert.ok(signedIn.every((fare) => fare.policy && fare.policy.projectedTotalZar === fare.totalForPaxZar));
  });

  it("fixed scenario totals and verdicts are unchanged", async () => {
    const expected: Record<string, [number, string]> = { "01": [1_840, "within"], "03": [29_860, "within"], "02": [41_240, "over"], "04": [117_400, "over"] };
    for (const [id, [total, outcome]] of Object.entries(expected)) {
      const trip = await startScenario(id);
      assert.equal(trip.totalZar, total, id);
      assert.equal(policy.evaluateTripPolicy(tripOf(trip.id))?.outcome, outcome, id);
    }
  });
});

describe("out-of-policy justification", () => {
  it("submitting an over-policy plan without a reason is refused; a reason reaches the approver", async () => {
    const trip = await startScenario("02");
    backToPlan(trip.id);
    for (const justification of [undefined, "", "   short   ", " 123456789 "]) {
      const refused = await read(await advanceRoute.POST(request({ opKey: "confirm-plan", actorId: trip.ownerId, justification }), params(trip.id)));
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "policy_justification_required");
      assert.equal(tripOf(trip.id).stage, "plan", "nothing was submitted");
      assert.equal((tripOf(trip.id) as Trip & { policyJustification?: unknown }).policyJustification, undefined);
    }
    const reason = "  Client board meeting moved to Cape Town at short notice.  ";
    const ok = await read(await advanceRoute.POST(request({ opKey: "confirm-plan", actorId: trip.ownerId, args: { justification: reason } }), params(trip.id)));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const saved = tripOf(trip.id);
    assert.equal(saved.stage, "approve");
    const stored = policy.justificationOf(saved)!;
    assert.equal(stored.text, reason.trim());
    assert.equal(stored.outcome, "over");
    assert.ok(stored.ruleIds.includes("R02-tier-cap"));
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "policy:justification" && entry.subjectId === trip.id);
    assert.equal(audit.length, 1);
    assert.equal((audit[0].payload as { text: string }).text, reason.trim());
    const approverOutput = JSON.stringify(saved.stageOutputs ?? saved);
    assert.match(approverOutput, /Client board meeting moved to Cape Town at short notice\./, "the approver's stage output shows the reason");
    assert.match(approverOutput, /R02-tier-cap over by R 6/);
  });

  it("a within-policy plan needs no reason", async () => {
    const trip = await startScenario("03");
    backToPlan(trip.id);
    const ok = await read(await advanceRoute.POST(request({ opKey: "confirm-plan", actorId: trip.ownerId }), params(trip.id)));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(policy.justificationOf(tripOf(trip.id)), undefined);
  });

  it("a reason given at creation is stored and audited", async () => {
    const trip = await startScenario("04", undefined, { justification: "Partner contract signing in Lagos." });
    assert.equal(policy.justificationOf(tripOf(trip.id))?.text, "Partner contract signing in Lagos.");
    assert.ok(store.db.state.auditLog.some((entry) => entry.action === "policy:justification" && entry.subjectId === trip.id));
  });
});

describe("server-issued offers in the cart (required sign-in)", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  it("ignores a tampered amount, vendor and VAT and takes the server's quote", async () => {
    const cookie = await login("USR-sipho");
    const trip = await startScenario("03", cookie);
    const fare = (await searchFlights(trip, cookie))[0];
    const put = await putCart(trip.id, { kind: "flight", booking: { offerId: fare.offerId, amountZar: 1, vendor: "Cheap Air", vatZar: 0, metadata: { from: "XXX" } } }, cookie);
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const leg = tripOf(trip.id).bookings.find((b) => b.offerId === fare.offerId)!;
    assert.equal(leg.amountZar, fare.totalForPaxZar);
    assert.equal(leg.vendor, fare.carrier);
    assert.equal(leg.metadata.from, fare.from);
    assert.ok(leg.vatZar >= 0 && leg.vatCategory);
    assert.equal(tripOf(trip.id).bookings.filter((b) => b.kind === "flight" && b.metadata.from === fare.from && b.metadata.to === fare.to).length, 1, "replaces the flight on that route");
  });

  it("client-priced legs without a server offer are refused", async () => {
    const cookie = await login("USR-sipho");
    const trip = await startScenario("03", cookie);
    const before = tripOf(trip.id).totalZar;
    const noOffer = await putCart(trip.id, { kind: "flight", booking: { vendor: "FlySafair", amountZar: 1 } }, cookie);
    assert.equal(noOffer.status, 400);
    assert.equal(noOffer.body.code, "offer_id_required");
    const ground = await putCart(trip.id, { kind: "ground", booking: { vendor: "Bolt", amountZar: 1 } }, cookie);
    assert.equal(ground.status, 409);
    assert.equal(tripOf(trip.id).totalZar, before);
  });

  it("an offer not issued for this trip, unknown, expired or of the wrong kind gets 409 and a prompt to search again", async () => {
    const cookie = await login("USR-sipho");
    const trip = await startScenario("03", cookie);
    const fare = (await searchFlights(trip, cookie))[0];
    const hotel = (await searchHotels(trip, cookie))[0];
    const before = structuredClone(tripOf(trip.id).bookings);

    const wrongKind = await putCart(trip.id, { kind: "flight", booking: { offerId: hotel.offerId } }, cookie);
    assert.equal(wrongKind.status, 409);
    assert.equal(wrongKind.body.code, "offer_kind_mismatch");

    // Issued to another trip only.
    const other = await startScenario("03", cookie);
    const elsewhere = (await searchFlights(other, cookie)).at(-1)!;
    issued.issuedOffersOf(tripOf(trip.id)).splice(0);
    await searchFlights(trip, cookie);
    issued.issuedOffersOf(tripOf(trip.id)).splice(issued.issuedOffersOf(tripOf(trip.id)).findIndex((o) => o.offerId === elsewhere.offerId), 1);
    const notIssued = await putCart(trip.id, { kind: "flight", booking: { offerId: elsewhere.offerId } }, cookie);
    assert.equal(notIssued.status, 409);
    assert.equal(notIssued.body.code, "offer_not_issued");
    assert.match(String(notIssued.body.error), /Search again/);

    // Quoted two weeks ago: in the ledger, but the quote has lapsed.
    const stale = fare.offerId.replace(/q\d{8}T\d{2}$/, "q20260901T00");
    (tripOf(trip.id) as Trip & { issuedOffers?: unknown }).issuedOffers = [...issued.issuedOffersOf(tripOf(trip.id)), { offerId: stale, kind: "flight", issuedAt: "2026-09-01T00:00:00.000Z", quoteExpiresAt: "2099-01-01T00:00:00.000Z" }] as never;
    const expired = await putCart(trip.id, { kind: "flight", booking: { offerId: stale } }, cookie);
    assert.equal(expired.status, 409);
    assert.equal(expired.body.code, "offer_expired");
    assert.match(String(expired.body.error), /expired.*Search again/);

    // A forged quote time in the future never resolves.
    const future = fare.offerId.replace(/q\d{8}T\d{2}$/, "q20991231T00");
    (tripOf(trip.id) as Trip & { issuedOffers?: unknown }).issuedOffers = [...issued.issuedOffersOf(tripOf(trip.id)), { offerId: future, kind: "flight", issuedAt: "2026-09-15T00:00:00.000Z", quoteExpiresAt: "2099-01-01T00:00:00.000Z" }] as never;
    const forged = await putCart(trip.id, { kind: "flight", booking: { offerId: future } }, cookie);
    assert.equal(forged.status, 409);
    assert.equal(forged.body.code, "offer_unknown");

    assert.deepEqual(tripOf(trip.id).bookings, before, "refused changes leave the cart as it was");
  });

  it("trip creation ignores client cart prices; the plan comes from server quotes", async () => {
    const cookie = await login("USR-sipho");
    const fixture = scenarios.find((s) => s.id === "03")!;
    const seedTrip = structuredClone(fixture.seedTrip) as Record<string, unknown>;
    seedTrip.bookings = [{ kind: "flight", vendor: "FlySafair", amountZar: 1, metadata: { from: "JNB", to: "CPT" } }];
    const { status, body } = await read(await startRoute.POST(request({ prompt: fixture.seedPrompt, pipeline: "booking", tripSeed: seedTrip }, { cookie })));
    assert.equal(status, 200, JSON.stringify(body));
    const trip = tripOf((body.trip as Trip).id);
    assert.ok(trip.bookings.every((leg) => leg.amountZar !== 1), "the R 1 client price never reaches the cart");
    assert.ok(trip.bookings.filter((leg) => leg.kind === "flight" || leg.kind === "hotel").every((leg) => leg.offerId), "every quotable leg names a server offer");
  });

  it("a guided tile's server-defined scenario cart keeps its fixed total in required mode", async () => {
    const cookie = await login("USR-sipho");
    assert.equal((await startScenario("03", cookie)).totalZar, 29_860);
    const fixture = scenarios.find((s) => s.id === "03")!;
    const altered = structuredClone(fixture.seedTrip) as { bookings: Array<{ amountZar: number }> };
    altered.bookings[1].amountZar -= 1;
    const { body } = await read(await startRoute.POST(request({ prompt: fixture.seedPrompt, pipeline: "booking", tripSeed: altered }, { cookie })));
    assert.ok(tripOf((body.trip as Trip).id).bookings.every((leg) => leg.amountZar !== 16_079), "one changed price makes it a client cart");
  });

  it("demo mode keeps the client-described leg (simulated price rise)", async () => {
    delete process.env.SAFIRI_AUTH_MODE;
    const trip = await startScenario("03");
    const put = await putCart(trip.id, { kind: "hotel", booking: { vendor: "Demo Surge Hotel", amountZar: 12_345 } });
    assert.equal(put.status, 200);
    const leg = tripOf(trip.id).bookings.find((b) => b.kind === "hotel")!;
    assert.equal(leg.amountZar, 12_345);
    assert.equal(leg.offerId, undefined);
    assert.equal(leg.source, "demo");
  });
});
