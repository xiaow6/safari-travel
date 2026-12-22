/**
 * Round 6 of offers & policy: the business clock, traveller-profile
 * readiness before booking, lost-update protection on policy settings, and
 * target prices. In-memory store, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let clock: typeof import("../lib/pipeline/clock");
let profile: typeof import("../lib/profile");
let tools: typeof import("../lib/agents/tools");
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let loginRoute: typeof import("../app/api/auth/login/route");
let hotelCapsRoute: typeof import("../app/api/admin/hotel-caps/route");
let destinationsRoute: typeof import("../app/api/admin/destinations/route");
let requirementRoute: typeof import("../app/api/admin/profile-requirement/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const ADMIN = "USR-r6-admin";
const ADMIN_2 = "USR-r6-admin-2";
const passwords = new Map<string, string>();
const KEY = randomBytes(32).toString("base64");
const DOCUMENT_NUMBER = "P7654321";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Round 6 tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  clock = await import("../lib/pipeline/clock");
  profile = await import("../lib/profile");
  tools = await import("../lib/agents/tools");
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  hotelCapsRoute = await import("../app/api/admin/hotel-caps/route");
  destinationsRoute = await import("../app/api/admin/destinations/route");
  requirementRoute = await import("../app/api/admin/profile-requirement/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  process.env.SAFIRI_DATA_KEY = KEY;
  clock.setBusinessClock();
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  const orgId = userOf("USR-sipho").orgId;
  for (const id of [ADMIN, ADMIN_2]) {
    const admin: User = { id, orgId, role: "admin", tier: 3, email: `${id.toLowerCase()}@example.test`, firstName: "Round", lastName: id.endsWith("2") ? "Two" : "Six", department: "Operations", costCentreId: "CC-OPS-HR-2026" };
    store.db.state.users.push(admin);
  }
  for (const userId of [ADMIN, ADMIN_2, "USR-sipho"]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

afterEach(() => {
  clock.setBusinessClock();
  delete process.env.SAFIRI_AUTH_MODE;
  process.env.SAFIRI_AI_MODE = "demo";
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_DATA_KEY;
  assert.equal(networkCalls, 0, "no network requests");
});

const tx = <T>(fn: () => Promise<T> | T) => store.db.tx(fn);
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const userOf = (id: string) => store.db.state.users.find((u) => u.id === id)!;
const orgOf = () => store.db.state.organizations.find((o) => o.id === userOf("USR-sipho").orgId)!;
const fixture = (id: string) => scenarios.find((s) => s.id === id)!;
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const auditsOf = (subjectId: string, action: string) => store.db.state.auditLog.filter((entry) => entry.subjectId === subjectId && entry.action === action);

async function start(id: string): Promise<Trip> {
  const f = fixture(id);
  return tx(() => runner.startTrip(f.seedPrompt, { initiatorId: f.seedActorId, pipeline: f.pipeline, tripSeed: structuredClone(f.seedTrip) as Partial<Trip> }));
}

const request = (url: string, method: string, body?: unknown, cookie?: string) => new Request(`http://safiri.test${url}`, {
  method,
  headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function read(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function login(userId: string): Promise<string> {
  const response = await loginRoute.POST(request("/api/auth/login", "POST", { email: userOf(userId).email, password: passwords.get(userId) }));
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

const advance = async (tripId: string, body: Record<string, unknown>, cookie?: string) =>
  read(await advanceRoute.POST(request(`/api/trips/${tripId}/advance`, "POST", body, cookie), params(tripId)));

function completeProfile(userId: string) {
  const user = userOf(userId);
  const patch = profile.parseProfilePatch({
    acceptNotice: profile.PROFILE_NOTICE.version,
    legalName: { givenNames: user.firstName, surname: user.lastName },
    document: { type: "passport", country: "ZAF", expiresOn: "2032-03-31", number: DOCUMENT_NUMBER },
    dateOfBirth: "1988-07-19",
    nationality: "ZAF",
  });
  return tx(() => profile.applyProfilePatch(userId, user, patch));
}

describe("business clock", () => {
  it("in the demonstration, payment, decisions and submission are on the demo calendar and in order", async () => {
    const trip = await start("02");
    const submittedAt = tripOf(trip.id).policyAtSubmission!.at;
    assert.equal(submittedAt.slice(0, 10), "2026-09-15");
    assert.equal((await advance(trip.id, { opKey: "approve", expectedStage: "approve" })).status, 200);
    assert.equal((await advance(trip.id, { opKey: "finance-approve", expectedStage: "finance-approve" })).status, 200);
    const done = tripOf(trip.id);
    const [first, second] = done.approvals.filter((a) => a.stepId === "approve" || a.stepId === "finance-approve");
    for (const at of [first.decidedAt, second.decidedAt, done.paymentRecord!.settledAt]) assert.equal(at.slice(0, 10), "2026-09-15", at);
    assert.ok(Date.parse(submittedAt) < Date.parse(first.decidedAt), "submission before the first decision");
    assert.ok(Date.parse(first.decidedAt) < Date.parse(second.decidedAt), "two decisions are not at the same instant");
    assert.ok(Date.parse(second.decidedAt) <= Date.parse(done.paymentRecord!.settledAt));
    // Audit entries stay on the real clock.
    const audit = auditsOf(trip.id, "stage:pay:settled")[0] ?? store.db.state.auditLog.at(-1)!;
    assert.ok(Math.abs(Date.parse(audit.at) - Date.now()) < 60_000);
  });

  it("follows the audit log, so the same steps after the same seed give the same times", async () => {
    const run = async () => {
      seed(42);
      store.db.bootstrapped = true;
      const trip = await start("03");
      await advance(trip.id, { opKey: "approve" });
      const t = tripOf(trip.id);
      return [t.policyAtSubmission!.at, t.approvals.at(-1)!.decidedAt, t.paymentRecord!.settledAt];
    };
    assert.deepEqual(await run(), await run());
  });

  it("is the real clock outside the demonstration, and can be replaced in tests", () => {
    process.env.SAFIRI_AI_MODE = "live";
    assert.ok(Math.abs(clock.businessNowMs() - Date.now()) < 1_000);
    process.env.SAFIRI_AI_MODE = "demo";
    clock.setBusinessClock(() => Date.parse("2027-01-02T03:04:05Z"));
    assert.equal(clock.businessNowIso(), "2027-01-02T03:04:05.000Z");
  });

  it("change requests and their payment entries are on the business clock", async () => {
    const trip = await start("03");
    await advance(trip.id, { opKey: "approve" });
    await advance(trip.id, { opKey: "finish" });
    await advance(trip.id, { opKey: "request-cancellation", args: { reason: "The client cancelled the review." } });
    await advance(trip.id, { opKey: "approve" });
    const request = tripOf(trip.id).changeRequests![0];
    for (const at of [request.requestedAt, request.decidedAt!, request.result!.completedAt, tripOf(trip.id).paymentRecord!.adjustments![0].settledAt]) {
      assert.equal(at.slice(0, 10), "2026-09-15", at);
    }
  });
});

describe("traveller profiles before booking", () => {
  async function approvedToSearch(): Promise<Trip> {
    process.env.SAFIRI_AUTH_MODE = "required";
    const trip = await start("03");
    await tx(() => runner.advanceTrip(trip.id, "approve", { actorId: trip.approvalWorkflow!.steps[0].actorId }));
    return tripOf(trip.id);
  }

  it("with the setting on and real sign-in, booking waits with field names only, then goes ahead on the owner's retry", async () => {
    orgOf().profileRequirement = { requireCompleteBeforeBooking: true, updatedAt: new Date().toISOString(), updatedBy: ADMIN };
    const trip = await approvedToSearch();
    assert.equal(trip.stage, "search");
    assert.equal(trip.paymentRecord, undefined);
    assert.ok(trip.bookings.every((leg) => !leg.reference || !/^(PNR|HTL|GRD)-/.test(leg.reference)), "nothing reserved");
    const hold = trip.profileHold!;
    assert.equal(hold.travellers.length, 5);
    assert.ok(hold.travellers.every((t) => t.missing.includes("travel-document") && t.name));
    const audit = auditsOf(trip.id, "trip:profiles:hold");
    assert.equal(audit.length, 1);
    assert.deepEqual((audit[0].payload!.recipients as string[]).sort(), [...trip.travellerIds].sort(), "owner and the travellers concerned");

    // Retry with nothing changed: still waiting, nobody notified again.
    let r = await tx(() => runner.advanceTrip(trip.id, "confirm-cart", { actorId: trip.ownerId }));
    assert.equal(r.stage, "search");
    assert.equal(auditsOf(trip.id, "trip:profiles:hold").length, 1);

    for (const id of trip.travellerIds.slice(0, 4)) completeProfile(id);
    r = await tx(() => runner.advanceTrip(trip.id, "confirm-cart", { actorId: trip.ownerId }));
    assert.equal(r.stage, "search");
    assert.deepEqual(tripOf(trip.id).profileHold!.travellers.map((t) => t.travellerId), [trip.travellerIds[4]]);
    assert.equal(auditsOf(trip.id, "trip:profiles:hold").length, 2, "the list changed");

    completeProfile(trip.travellerIds[4]);
    r = await tx(() => runner.advanceTrip(trip.id, "confirm-cart", { actorId: trip.ownerId }));
    const booked = tripOf(trip.id);
    assert.equal(booked.stage, "distribute");
    assert.ok(booked.paymentRecord);
    assert.equal(booked.profileHold, undefined);
    assert.equal(auditsOf(trip.id, "trip:profiles:ready").length, 1);
    // Identity read through bookingIdentityFor: one audited read per traveller, nothing copied.
    for (const id of booked.travellerIds) {
      const reads = store.db.state.auditLog.filter((e) => e.subjectId === id && e.action === "profile:read" && (e.payload as Record<string, unknown>).tripId === trip.id);
      assert.equal(reads.length, 1, id);
      assert.equal((reads[0].payload as Record<string, unknown>).purpose, "reservation");
    }
    const everything = JSON.stringify([booked, store.db.state.auditLog.filter((e) => e.subjectId === trip.id)]);
    assert.ok(!everything.includes(DOCUMENT_NUMBER), "no document number on the trip, its outputs or its audit");
  });

  it("with the setting off, booking goes ahead and the gaps are kept as a warning", async () => {
    const trip = await approvedToSearch();
    const booked = tripOf(trip.id);
    assert.equal(booked.stage, "distribute");
    assert.equal(booked.profileHold, undefined);
    assert.equal(booked.profileWarning!.travellers.length, 5);
    assert.equal(auditsOf(trip.id, "trip:profiles:incomplete").length, 1);
    assert.equal(auditsOf(trip.id, "trip:profiles:hold").length, 0);
  });

  it("under demonstration sign-in the setting never holds a booking", async () => {
    orgOf().profileRequirement = { requireCompleteBeforeBooking: true, updatedAt: new Date().toISOString(), updatedBy: ADMIN };
    const trip = await start("03");
    await advance(trip.id, { opKey: "approve" });
    assert.equal(tripOf(trip.id).stage, "distribute");
    assert.ok(tripOf(trip.id).profileWarning);
  });
});

describe("settings saves without lost updates", () => {
  const routesUnderTest = () => [
    { name: "hotel-caps", route: hotelCapsRoute, url: "/api/admin/hotel-caps", a: { defaultNightlyCapZar: 2_400, seasons: [], cities: [] }, b: { defaultNightlyCapZar: 3_000, seasons: [], cities: [] } },
    { name: "destinations", route: destinationsRoute, url: "/api/admin/destinations", a: { destinations: [{ code: "LOS", level: "advisory", note: "Check the advisory." }] }, b: { destinations: [{ code: "LOS", level: "blocked", note: "Not now." }] } },
    { name: "profile-requirement", route: requirementRoute, url: "/api/admin/profile-requirement", a: { requireCompleteBeforeBooking: true }, b: { requireCompleteBeforeBooking: false } },
  ];

  it("a save based on an older version answers 409 settings_changed with the current document", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const one = await login(ADMIN);
    const two = await login(ADMIN_2);
    for (const { name, route, url, a, b } of routesUnderTest()) {
      const loaded = await read(await route.GET(request(url, "GET", undefined, one)));
      assert.equal(loaded.status, 200, name);
      assert.equal(loaded.body.updatedAt, null, name);
      const firstSave = await read(await route.PUT(request(url, "PUT", { ...a, updatedAt: loaded.body.updatedAt }, two)));
      assert.equal(firstSave.status, 200, `${name}: ${JSON.stringify(firstSave.body)}`);
      assert.equal(firstSave.body.deprecation, undefined);
      const stale = await read(await route.PUT(request(url, "PUT", { ...b, updatedAt: loaded.body.updatedAt }, one)));
      assert.equal(stale.status, 409, name);
      assert.equal(stale.body.code, "settings_changed");
      assert.equal(stale.body.current.updatedAt, firstSave.body.updatedAt, name);
      const fresh = await read(await route.PUT(request(url, "PUT", { ...b, updatedAt: stale.body.current.updatedAt }, one)));
      assert.equal(fresh.status, 200, name);
      assert.ok(Date.parse(fresh.body.updatedAt) > Date.parse(firstSave.body.updatedAt), name);
      const legacy = await read(await route.PUT(request(url, "PUT", a, two)));
      assert.equal(legacy.status, 200, name);
      assert.match(legacy.body.deprecation, /updatedAt/, name);
      const bad = await read(await route.PUT(request(url, "PUT", { ...a, updatedAt: 5 }, two)));
      assert.equal(bad.status, 400, name);
    }
    assert.equal(auditsOf(orgOf().id, "admin:profile-requirement:update").length, 3);
  });

  it("the profile requirement validates its input and says whether it applies now", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const cookie = await login(ADMIN);
    assert.equal((await read(await requirementRoute.PUT(request("/api/admin/profile-requirement", "PUT", { requireCompleteBeforeBooking: "yes" }, cookie)))).status, 400);
    assert.equal((await read(await requirementRoute.PUT(request("/api/admin/profile-requirement", "PUT", { requireCompleteBeforeBooking: true, extra: 1 }, cookie)))).status, 400);
    const on = await read(await requirementRoute.PUT(request("/api/admin/profile-requirement", "PUT", { requireCompleteBeforeBooking: true, updatedAt: null }, cookie)));
    assert.deepEqual({ ...on.body, updatedAt: undefined }, { requireCompleteBeforeBooking: true, configured: true, enforcedNow: true, updatedAt: undefined, updatedBy: ADMIN, changed: true });
    assert.equal((await read(await requirementRoute.GET(request("/api/admin/profile-requirement", "GET", undefined, await login("USR-sipho"))))).status, 403);
  });
});

describe("target price", () => {
  it("a search returns the median of its options, or the hotel cap where one applies", async () => {
    const hotels = await tx(() => tools.callTool("search_hotels", { city: "LOS", checkIn: "2026-09-22", checkOut: "2026-09-24", rooms: 1 }, { actorId: "USR-sipho" }));
    assert.ok(hotels.ok);
    assert.deepEqual((hotels.result as { targetPrice: unknown }).targetPrice, { referenceZar: 6_578, basis: "median", optionCount: 4 });
    const flights = await tx(() => tools.callTool("search_flights", { from: "JNB", to: "LOS", date: "2026-09-22" }, { actorId: "USR-sipho" }));
    assert.deepEqual((flights.result as { targetPrice: unknown }).targetPrice, { referenceZar: 3_879, basis: "median", optionCount: 3 });

    orgOf().hotelCaps = { defaultNightlyCapZar: 3_000, seasons: [], cities: [], updatedAt: new Date().toISOString(), updatedBy: ADMIN };
    const capped = await tx(() => tools.callTool("search_hotels", { city: "LOS", checkIn: "2026-09-22", checkOut: "2026-09-24", rooms: 1, travellerId: "USR-sipho" }, { actorId: "USR-sipho" }));
    assert.deepEqual((capped.result as { targetPrice: unknown }).targetPrice, { referenceZar: 6_000, basis: "hotel-cap", optionCount: 4 });
  });

  it("each searched leg's target and saving are stored at submission; fixture legs have none", async () => {
    const trip = await tx(() => runner.startTrip("Fly me from Johannesburg to Lagos on 2026-09-22, back 2026-09-24 for a client meeting, staying at the Lagos Continental", { initiatorId: "USR-sipho" }));
    assert.equal((await advance(trip.id, { opKey: "confirm-plan", expectedStage: "plan", justification: "The client office is next to this hotel." })).status, 200);
    const submitted = tripOf(trip.id);
    const targets = submitted.policyAtSubmission!.targetPrices!;
    assert.deepEqual(submitted.policy!.targetPrices, targets);
    const hotel = targets.find((t) => t.kind === "hotel")!;
    assert.deepEqual({ ...hotel }, { legIndex: hotel.legIndex, kind: "hotel", vendor: "Lagos Continental", amountZar: 8_420, referenceZar: 6_578, basis: "median", optionCount: 4, savingZar: -1_842 });
    assert.equal(targets.filter((t) => t.kind === "flight").length, submitted.bookings.filter((l) => l.kind === "flight").length);
    for (const t of targets) assert.equal(t.savingZar, t.referenceZar! - t.amountZar);

    const fixtureTrip = await start("02");
    assert.deepEqual(tripOf(fixtureTrip.id).policyAtSubmission!.targetPrices, []);
  });
});
