/**
 * The out-of-policy justification gate in the runner, traveller auto-fill,
 * the scenario 06 subtitle and hotel caps by city and season (R4).
 * In-memory store, network blocked, demo mode unless a test says otherwise.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { HotelCapPolicy, Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let policy: typeof import("../lib/policy");
let tools: typeof import("../lib/agents/tools");
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let loginRoute: typeof import("../app/api/auth/login/route");
let capsRoute: typeof import("../app/api/admin/hotel-caps/route");
let startRoute: typeof import("../app/api/trips/start/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const ADMIN = "USR-caps-admin";
const passwords = new Map<string, string>();

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Runner policy tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  policy = await import("../lib/policy");
  tools = await import("../lib/agents/tools");
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  capsRoute = await import("../app/api/admin/hotel-caps/route");
  startRoute = await import("../app/api/trips/start/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  const orgId = store.db.state.users.find((u) => u.id === "USR-sipho")!.orgId;
  const admin: User = { id: ADMIN, orgId, role: "admin", tier: 3, email: "caps-admin@example.test", firstName: "Caps", lastName: "Admin", department: "Operations", costCentreId: "CC-OPS-HR-2026" };
  store.db.state.users.push(admin);
  for (const userId of [ADMIN, "USR-sipho"]) {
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

const tx = <T>(fn: () => Promise<T> | T) => store.db.tx(fn);
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const fixture = (id: string) => scenarios.find((s) => s.id === id)!;

async function start(id: string, seedTrip?: Record<string, unknown>, extra: { justification?: string } = {}): Promise<Trip> {
  const f = fixture(id);
  return tx(() => runner.startTrip(f.seedPrompt, {
    initiatorId: f.seedActorId,
    pipeline: f.pipeline,
    tripSeed: structuredClone(seedTrip ?? f.seedTrip) as Partial<Trip>,
    ...extra,
  }));
}

/** Scenario 02's cart with one price changed: no longer the fixture, so no fixture reason. */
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

const capsRequest = (cookie: string, body?: unknown) => new Request("http://safiri.test/api/admin/hotel-caps", {
  method: body === undefined ? "GET" : "PUT",
  headers: { "content-type": "application/json", cookie },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function read(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("justification gate in the runner", () => {
  it("scenario 03 replays unchanged: R 29,860, within policy, straight to approval", async () => {
    const trip = await start("03");
    assert.equal(trip.totalZar, 29_860);
    assert.equal(trip.stage, "approve");
    assert.equal(trip.policyJustification, undefined);
    assert.equal(trip.policyAtSubmission?.outcome, "within");
  });

  it("built-in over-policy scenarios bring their server-defined reason and still reach approval", async () => {
    for (const id of ["02", "04"]) {
      const trip = await start(id);
      assert.equal(trip.stage, "approve", id);
      assert.equal(trip.policyJustification?.text, fixture(id).justification, id);
      assert.equal(trip.policyAtSubmission?.outcome, "over", id);
    }
  });

  it("an over-policy cart without a reason is not auto-submitted; confirm-plan refuses it unchanged", async () => {
    const trip = await start("02", edited02());
    assert.equal(trip.stage, "plan", "held for the traveller's reason");
    assert.equal(trip.approvals.length, 0);
    assert.equal(trip.policyAtSubmission, undefined);
    const before = JSON.stringify(tripOf(trip.id));
    await assert.rejects(tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: trip.ownerId })), policy.JustificationRequiredError);
    await assert.rejects(tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: trip.ownerId, justification: "too short" })), policy.JustificationRequiredError);
    assert.equal(JSON.stringify(tripOf(trip.id)), before, "a refused submission changes nothing");

    const submitted = await tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: trip.ownerId, args: { justification: "Keynote at AfCFTA, booked late by the organisers." } }));
    assert.equal(submitted.stage, "approve");
    assert.equal(submitted.policyJustification?.text, "Keynote at AfCFTA, booked late by the organisers.");
    assert.equal(submitted.policyJustification?.submittedBy, trip.ownerId);
  });

  it("a reason passed to startTrip lets the cascade submit", async () => {
    const trip = await start("02", edited02(), { justification: "Keynote at AfCFTA, booked late by the organisers." });
    assert.equal(trip.stage, "approve");
    assert.equal(trip.policyJustification?.submittedBy, fixture("02").seedActorId);
  });

  it("the clarify path holds an over-policy plan too", async () => {
    let trip = await tx(() => runner.startTrip("Take 5 of my team to Cape Town from 2030-09-17 to 2030-09-19 for the FSCA review.", { initiatorId: "USR-sipho" }));
    assert.equal(trip.brief?.status, "needs-clarification");
    trip = await tx(() => runner.clarifyTrip(trip.id, "Johannesburg"));
    assert.ok(trip.bookings.length > 0);
    assert.equal(policy.evaluateTripPolicy(trip)?.outcome, "over", "five travellers exceed the Tier 3 trip cap");
    assert.equal(trip.stage, "plan");
  });
});

describe("built-in demonstrations run by clicks alone", () => {
  /** The body the Hub and the home shortcuts send for a scenario tile. */
  const hubBody = (id: string, withActor: boolean) => {
    const f = fixture(id);
    return { prompt: f.seedPrompt, ...(withActor ? { actorId: f.seedActorId } : {}), pipeline: f.pipeline, tripSeed: f.seedTrip };
  };
  const startVia = async (body: unknown, cookie?: string) => {
    const response = await startRoute.POST(new Request("http://safiri.test/api/trips/start", {
      method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
    }));
    const json = await response.json() as { trip: Trip; error?: string };
    assert.equal(response.status, 200, json.error);
    return json.trip;
  };

  it("no scenario stops at plan waiting for a reason (demo mode, Hub and example prompt)", async () => {
    for (const scenario of scenarios) {
      const trip = await startVia(hubBody(scenario.id, true));
      assert.equal(trip.submissionHold, undefined, scenario.id);
      assert.notEqual(trip.stage, "plan", `${scenario.id} must not wait at plan`);
      if (scenario.pipeline === "booking") assert.equal(policy.submissionNeedsJustification(trip), false, scenario.id);
    }
    // "Use example" puts the guided scenario's prompt in the box; the Hub then sends the fixture.
    const guided = scenarios.find((s) => s.id === "03")!;
    assert.equal((await startVia(hubBody(guided.id, true))).totalZar, 29_860);
  });

  it("signed in, the employee's tiles also run past plan", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const cookie = await login("USR-sipho");
    // 04 is booked by an assistant and 06 is demo-only; both are covered in demo mode above.
    for (const id of ["01", "02", "03", "05"]) {
      const trip = await startVia(hubBody(id, false), cookie);
      assert.equal(trip.submissionHold, undefined, id);
      assert.notEqual(trip.stage, "plan", id);
    }
  });
});

describe("traveller auto-fill", () => {
  it("skips deactivated colleagues when filling a group from the department", async () => {
    const sipho = store.db.state.users.find((u) => u.id === "USR-sipho")!;
    const colleagues = store.db.state.users.filter((u) => u.department === sipho.department && u.id !== sipho.id);
    assert.ok(colleagues.length >= 5);
    // The first colleagues the fill would pick, other than people who approve.
    const gone = colleagues.filter((u) => u.id !== sipho.managerId && !["USR-tshabalala", "USR-mandla"].includes(u.id)).slice(0, 2);
    const firstPicks = colleagues.slice(0, 6).map((u) => u.id);
    assert.ok(gone.every((u) => firstPicks.includes(u.id)), "the deactivated people would otherwise be picked");
    for (const user of gone) user.deactivatedAt = "2026-09-01T00:00:00.000Z";

    const seeded = await start("03");
    assert.equal(seeded.travellerIds.length, 5);
    assert.ok(seeded.travellerIds.every((id) => !gone.some((u) => u.id === id)), "start skips deactivated users");

    let trip = await tx(() => runner.startTrip("Take 4 of my team to Cape Town from 2030-09-17 to 2030-09-19.", { initiatorId: "USR-sipho" }));
    trip = await tx(() => runner.clarifyTrip(trip.id, "Johannesburg"));
    // A typed count names nobody (round 12 Z2): the seats wait to be named.
    assert.deepEqual(trip.travellerIds, ["USR-sipho"]);
    assert.equal(trip.unnamedTravellers, 3);
    assert.ok(trip.travellerIds.every((id) => !gone.some((u) => u.id === id)), "clarify adds no deactivated users");
  });
});

describe("scenario 06 subtitle", () => {
  it("counts the receipts the rules actually send to review", async () => {
    const subtitle = fixture("06").subtitle;
    const match = /Reconcile (\d+) sample receipts · (\d+) needs? review/.exec(subtitle);
    assert.ok(match, subtitle);
    const trip = await start("06");
    const receipts = store.db.state.receipts.filter((r) => r.tripId === trip.id);
    assert.equal(receipts.length, Number(match[1]));
    assert.equal(receipts.filter((r) => r.review?.state === "pending").length, Number(match[2]));
    assert.equal(match[2], "3");
  });
});

describe("hotel caps by city and season (R4)", () => {
  const caps: HotelCapPolicy = {
    defaultNightlyCapZar: 2_000,
    seasons: [{ id: "peak", label: "Summer peak", from: "12-01", to: "01-31" }, { id: "conference", label: "Conference season", from: "09-01", to: "09-30" }],
    cities: [{ city: "CPT", caps: { standard: 2_500, peak: 3_500 } }, { city: "JNB", caps: { conference: 3_000 } }],
  };

  it("a night takes the city's season cap, then its standard cap, then the default", () => {
    assert.deepEqual(policy.nightlyCap(caps, "CPT", "2026-12-24"), { date: "2026-12-24", season: "peak", capZar: 3_500, source: "city-season" });
    assert.equal(policy.nightlyCap(caps, "CPT", "2027-01-15")?.capZar, 3_500, "season wraps the year end");
    assert.deepEqual(policy.nightlyCap(caps, "CPT", "2026-09-22"), { date: "2026-09-22", season: "conference", capZar: 2_500, source: "city-standard" });
    assert.equal(policy.nightlyCap(caps, "JNB", "2026-09-22")?.capZar, 3_000);
    assert.deepEqual(policy.nightlyCap(caps, "JNB", "2026-10-22"), { date: "2026-10-22", season: "standard", capZar: 2_000, source: "default" });
    assert.equal(policy.nightlyCap(caps, "DUR", "2026-10-22")?.source, "default");
    assert.equal(policy.nightlyCap({ ...caps, defaultNightlyCapZar: null }, "DUR", "2026-10-22"), undefined);
    const stay = policy.stayCap(caps, { city: "CPT", checkIn: "2026-11-30", nights: 2, rooms: 3 })!;
    assert.deepEqual(stay.nights.map((n) => n.capZar), [2_500, 3_500], "each night is capped by its own season");
    assert.equal(stay.allowedZar, (2_500 + 3_500) * 3);
  });

  it("R06 reports how far a hotel is over the stay's cap", () => {
    const ctx = { travellerTier: 3, budgetRemainingZar: 1e9, hotelCaps: caps };
    const hotel = { kind: "hotel", vendor: "The Westin", city: "CPT", checkIn: "2026-09-22", nights: 2, rooms: 1, withinHotelBand: true };
    const over = policy.evaluateItem({ ...hotel, amountZar: 5_600 }, ctx).find((r) => r.ruleId === "R06-hotel-band")!;
    assert.equal(over.outcome, "over");
    assert.equal(over.overByZar, 600);
    assert.match(over.message, /Cape Town hotel limit of R 5[  ]000/);
    assert.equal(policy.evaluateItem({ ...hotel, amountZar: 5_000 }, ctx).find((r) => r.ruleId === "R06-hotel-band")!.outcome, "within");
    const noCaps = policy.evaluateItem({ ...hotel, amountZar: 99_000, withinHotelBand: false }, { ...ctx, hotelCaps: null });
    assert.equal(noCaps.find((r) => r.ruleId === "R06-hotel-band")!.outcome, "approval-required", "without caps the hotel band still applies");
  });

  it("validates admin input", () => {
    const isCity = (code: string) => ["CPT", "JNB", "DUR"].includes(code);
    assert.ok(policy.parseHotelCapPolicy(caps, isCity).ok);
    const bad: Array<[unknown, string]> = [
      [{ ...caps, extra: 1 }, "extra"],
      [{ ...caps, defaultNightlyCapZar: -5 }, "defaultNightlyCapZar"],
      [{ ...caps, seasons: [...caps.seasons, { id: "late", label: "Late", from: "01-15", to: "02-15" }] }, "seasons"],
      [{ ...caps, seasons: [{ id: "standard", label: "x", from: "01-01", to: "01-02" }] }, "seasons"],
      [{ ...caps, seasons: [{ id: "x", label: "x", from: "02-30", to: "03-01" }] }, "seasons"],
      [{ ...caps, cities: [{ city: "XXX", caps: {} }] }, "cities"],
      [{ ...caps, cities: [{ city: "CPT", caps: { winter: 1 } }] }, "cities"],
      [{ ...caps, cities: [{ city: "CPT", caps: {} }, { city: "cpt", caps: {} }] }, "cities"],
    ];
    for (const [body, field] of bad) {
      const result = policy.parseHotelCapPolicy(body, isCity);
      assert.equal(result.ok, false, JSON.stringify(body));
      assert.equal(!result.ok && result.field, field);
    }
  });

  it("admin API: admin only, table view, audited, and applies to new searches only", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const admin = await login(ADMIN);
    const employee = await login("USR-sipho");
    assert.equal((await capsRoute.GET(capsRequest(employee))).status, 403);
    assert.equal((await capsRoute.PUT(capsRequest(employee, caps))).status, 403);

    const empty = await read(await capsRoute.GET(capsRequest(admin)));
    assert.equal(empty.status, 200);
    assert.equal(empty.body.configured, false);

    // A trip submitted before any caps exist.
    const submitted = await start("03");
    assert.equal(submitted.stage, "approve");
    const unsubmitted = await start("02", edited02());
    assert.equal(unsubmitted.stage, "plan");

    // Cape Town hotels capped low enough that the scenario hotel is over.
    const low = { ...caps, cities: [{ city: "CPT", caps: { standard: 1_000 } }, { city: "LOS", caps: { standard: 1_000 } }] };
    const put = await read(await capsRoute.PUT(capsRequest(admin, low)));
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body.changed, ["defaultNightlyCapZar", "seasons", "cities"]);
    assert.deepEqual((put.body.columns as Array<{ id: string }>).map((c) => c.id), ["standard", "peak", "conference"]);
    const row = (put.body.rows as Array<Record<string, unknown>>).find((r) => r.city === "CPT")!;
    assert.equal(row.cityName, "Cape Town");
    assert.deepEqual(row.caps, { standard: 1_000, peak: null, conference: null });
    assert.deepEqual(row.effective, { standard: 1_000, peak: 1_000, conference: 1_000 });
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "admin:hotel-caps:update");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actorId, ADMIN);

    const again = await read(await capsRoute.PUT(capsRequest(admin, low)));
    assert.deepEqual(again.body.changed, [], "no change, no audit entry");
    assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "admin:hotel-caps:update").length, 1);
    assert.equal((await capsRoute.PUT(capsRequest(admin, { ...low, cities: [{ city: "ZZZ", caps: {} }] }))).status, 400);

    // The submitted trip keeps the result recorded at submission.
    const kept = policy.evaluateTripPolicy(tripOf(submitted.id))!;
    assert.equal(kept.results.find((r) => r.ruleId === "R06-hotel-band")!.outcome, "within");
    assert.equal(tripOf(submitted.id).policyAtSubmission?.hotelCaps, null);
    // An unsubmitted trip and new searches use the new caps.
    const now = policy.evaluateTripPolicy(tripOf(unsubmitted.id))!;
    assert.equal(now.results.find((r) => r.ruleId === "R06-hotel-band")!.outcome, "over");
    const search = await tools.callTool("search_hotels", { city: "CPT", checkIn: "2026-09-22", checkOut: "2026-09-24", rooms: 1, travellerId: "USR-sipho" }, { actorId: "test" });
    const hotels = (search.result as { hotels: Array<{ totalForStayZar: number; policy: { results: Array<{ ruleId: string; outcome: string; overByZar: number | null }> } }> }).hotels;
    for (const hotel of hotels) {
      const r06 = hotel.policy.results.find((r) => r.ruleId === "R06-hotel-band")!;
      assert.equal(r06.outcome, "over");
      assert.equal(r06.overByZar, hotel.totalForStayZar - 2_000);
    }

    // Clearing removes the configuration.
    const cleared = await read(await capsRoute.PUT(capsRequest(admin, { defaultNightlyCapZar: null, seasons: [], cities: [] })));
    assert.equal(cleared.body.configured, false);
    assert.equal(store.db.state.organizations.find((o) => o.id === tripOf(submitted.id).orgId)?.hotelCaps, undefined);
  });
});
