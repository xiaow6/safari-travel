/**
 * Sign-in, sessions and server-side identity. Exercises real route handlers
 * against an in-memory store with network and model access blocked.
 * Passwords are random per run; no default credential exists anywhere.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trip } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let config: typeof import("../lib/server/config");
let loginRoute: typeof import("../app/api/auth/login/route");
let logoutRoute: typeof import("../app/api/auth/logout/route");
let meRoute: typeof import("../app/api/auth/me/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let tripRoute: typeof import("../app/api/trips/[id]/route");
let tripsRoute: typeof import("../app/api/trips/route");
let cartRoute: typeof import("../app/api/trips/[id]/cart/route");
let exportRoute: typeof import("../app/api/trips/[id]/export/route");
let expensesRoute: typeof import("../app/api/expenses/route");
let resolveRoute: typeof import("../app/api/expenses/resolve/route");
let auditRoute: typeof import("../app/api/audit/route");
let healthRoute: typeof import("../app/api/health/route");
let scenariosRoute: typeof import("../app/api/scenarios/route");
let collectTokenRoute: typeof import("../app/api/collect/[token]/route");
let startExpenseRoute: typeof import("../app/api/trips/[id]/start-expense/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
let temporaryDirectory: string;
/** Every response body the tests read, to check no hash ever leaks. */
const seenBodies: string[] = [];
const passwords = new Map<string, string>();

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  temporaryDirectory = await mkdtemp(join(tmpdir(), "safiri-auth-test-"));
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Auth tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  config = await import("../lib/server/config");
  loginRoute = await import("../app/api/auth/login/route");
  logoutRoute = await import("../app/api/auth/logout/route");
  meRoute = await import("../app/api/auth/me/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  tripRoute = await import("../app/api/trips/[id]/route");
  tripsRoute = await import("../app/api/trips/route");
  cartRoute = await import("../app/api/trips/[id]/cart/route");
  exportRoute = await import("../app/api/trips/[id]/export/route");
  expensesRoute = await import("../app/api/expenses/route");
  resolveRoute = await import("../app/api/expenses/resolve/route");
  auditRoute = await import("../app/api/audit/route");
  healthRoute = await import("../app/api/health/route");
  scenariosRoute = await import("../app/api/scenarios/route");
  collectTokenRoute = await import("../app/api/collect/[token]/route");
  startExpenseRoute = await import("../app/api/trips/[id]/start-expense/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  for (const userId of ["USR-sipho", "USR-tshabalala", "USR-mandla", "USR-naledi", "USR-finance", outsiderId()]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  await rm(temporaryDirectory, { recursive: true, force: true });
  assert.equal(networkCalls, 0, "auth tests make no network requests");
  for (const body of seenBodies) assert.doesNotMatch(body, /scrypt\$|passwordHash|tokenHash/, "no credential material in any response");
  assert.doesNotMatch(JSON.stringify(store.db.state.auditLog), /scrypt\$|passwordHash|tokenHash/, "no credential material in the audit log");
});

/** A generated employee outside the demo cast, in another department. */
function outsiderId(): string {
  const user = store.db.state.users.find((candidate) =>
    candidate.role === "employee" && candidate.department !== "Risk & Compliance" && /^USR-\d+$/.test(candidate.id));
  assert.ok(user, "seed has a generated employee");
  return user.id;
}

const userOf = (id: string) => store.db.state.users.find((candidate) => candidate.id === id)!;
const params = (id: string) => ({ params: Promise.resolve({ id }) });

function request(body?: unknown, opts: { cookie?: string; method?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", ...opts.headers };
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request("http://safiri.test/api", {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response: Response): Promise<{ status: number; body: Record<string, unknown> }> {
  const text = await response.text();
  seenBodies.push(text, response.headers.get("set-cookie") ?? "");
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body };
}

async function login(userId: string, secret = passwords.get(userId)!): Promise<{ status: number; body: Record<string, unknown>; cookie?: string; setCookie: string | null }> {
  const response = await loginRoute.POST(request({ email: userOf(userId).email, password: secret }));
  const setCookie = response.headers.get("set-cookie");
  const result = await read(response);
  const cookie = setCookie?.split(";")[0];
  return { ...result, cookie, setCookie };
}

async function startScenario(id: string, cookie?: string, actorId?: string): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === id)!;
  const { status, body } = await read(await startRoute.POST(request({
    prompt: fixture.seedPrompt,
    actorId: actorId ?? fixture.seedActorId,
    pipeline: fixture.pipeline,
    tripSeed: structuredClone(fixture.seedTrip),
  }, { cookie })));
  assert.equal(status, 200, JSON.stringify(body));
  return body.trip as Trip;
}

const advance = async (tripId: string, body: Record<string, unknown>, cookie?: string) =>
  read(await advanceRoute.POST(request(body, { cookie }), params(tripId)));

describe("configuration", () => {
  it("accepts only demo or required and defaults to demo", () => {
    delete process.env.SAFIRI_AUTH_MODE;
    assert.equal(config.getAuthMode(), "demo");
    process.env.SAFIRI_AUTH_MODE = "required";
    assert.equal(config.getAuthMode(), "required");
    for (const bad of ["Required", "true", "off", "live"]) {
      process.env.SAFIRI_AUTH_MODE = bad;
      assert.throws(() => config.getAuthMode(), /SAFIRI_AUTH_MODE/);
    }
    delete process.env.SAFIRI_AUTH_MODE;
  });

  it("an older data file without credential and session tables loads with them empty", async () => {
    const file = join(temporaryDirectory, "old.json");
    const snapshot = JSON.parse(JSON.stringify(store.db.state)) as Record<string, unknown>;
    delete snapshot.credentials;
    delete snapshot.authSessions;
    await writeFile(file, JSON.stringify(snapshot));
    store.db.loadSync(file);
    try {
      assert.deepEqual(store.db.state.credentials, []);
      assert.deepEqual(store.db.state.authSessions, []);
      assert.equal(store.db.state.users.length, (snapshot.users as unknown[]).length);
    } finally {
      store.db.loadSync(null);
    }
  });

  it("hashes are salted scrypt and verify only the right password", async () => {
    const secret = randomBytes(16).toString("hex");
    const [first, second] = await Promise.all([password.hashPassword(secret), password.hashPassword(secret)]);
    assert.match(first, /^scrypt\$16384\$8\$1\$/);
    assert.notEqual(first, second, "each hash has its own salt");
    assert.equal(await password.verifyPassword(secret, first), true);
    assert.equal(await password.verifyPassword(`${secret}x`, first), false);
    assert.equal(await password.verifyPassword(secret, "not-a-hash"), false);
    await assert.rejects(password.hashPassword("short"), /at least 12/);
  });
});

describe("login, sessions and logout", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  it("a correct password sets an HttpOnly SameSite=Lax session cookie and /me returns the safe profile", async () => {
    const result = await login("USR-sipho");
    assert.equal(result.status, 200);
    assert.match(result.setCookie ?? "", /^safiri_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200$/);
    assert.doesNotMatch(result.setCookie ?? "", /Secure/, "Secure is added only in production");
    assert.deepEqual(Object.keys(result.body.user as object).sort(), ["department", "email", "firstName", "id", "lastName", "role", "tier"]);
    const me = await read(await meRoute.GET(request(undefined, { cookie: result.cookie })));
    assert.equal(me.status, 200);
    assert.equal((me.body.user as { id: string }).id, "USR-sipho");
    const token = result.cookie!.split("=")[1];
    assert.equal(JSON.stringify(store.db.state.authSessions).includes(token), false, "only a hash of the token is stored");
    assert.ok(store.db.state.auditLog.some((entry) => entry.action === "auth:login" && entry.actorId === "USR-sipho"));
  });

  it("unknown accounts and wrong passwords fail identically", async () => {
    const wrong = await read(await loginRoute.POST(request({ email: userOf("USR-sipho").email, password: "definitely-not-it-123" })));
    const unknown = await read(await loginRoute.POST(request({ email: "nobody@example.invalid", password: "definitely-not-it-123" })));
    const noCredential = await read(await loginRoute.POST(request({ email: userOf("USR-sipho").email.replace("sipho", "x"), password: "definitely-not-it-123" })));
    assert.equal(wrong.status, 401);
    assert.deepEqual(unknown, wrong);
    assert.deepEqual(noCredential, wrong);
    // A seeded user without a credential cannot sign in either.
    const plain = store.db.state.users.find((user) => !passwords.has(user.id))!;
    assert.deepEqual(await read(await loginRoute.POST(request({ email: plain.email, password: "definitely-not-it-123" }))), wrong);
  });

  it("repeated failures lock the account temporarily, even for the right password", async () => {
    for (let attempt = 0; attempt < limiter.MAX_FAILURES_PER_ACCOUNT; attempt++) {
      assert.equal((await login("USR-sipho", "wrong-password-attempt")).status, 401);
    }
    const blocked = await loginRoute.POST(request({ email: userOf("USR-sipho").email, password: passwords.get("USR-sipho") }));
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    await read(blocked);
    assert.equal((await login("USR-mandla")).status, 200, "other accounts are unaffected");
  });

  it("an expired session is rejected", async () => {
    const { cookie } = await login("USR-sipho");
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie })))).status, 200);
    for (const session of store.db.state.authSessions) session.expiresAt = new Date(Date.now() - 1000).toISOString();
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie })))).status, 401);
    const me = await read(await meRoute.GET(request(undefined, { cookie })));
    assert.equal(me.status, 200, "the session probe never answers 401");
    assert.equal(me.body.user, null);
  });

  it("signed out, /api/auth/me answers 200 with user null while business routes still answer 401", async () => {
    const me = await read(await meRoute.GET(request()));
    assert.deepEqual([me.status, me.body], [200, { authMode: "required", user: null }]);
    assert.equal((await read(await tripsRoute.GET(request()))).status, 401);
  });

  it("logout revokes the server session and clears the cookie", async () => {
    const { cookie } = await login("USR-sipho");
    const response = await logoutRoute.POST(request({}, { cookie }));
    assert.match(response.headers.get("set-cookie") ?? "", /safiri_session=; .*Max-Age=0/);
    assert.equal((await read(response)).status, 200);
    assert.equal(store.db.state.authSessions.length, 0);
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie })))).status, 401, "the old cookie no longer works");
  });

  it("a forged cookie value is not a session", async () => {
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: `safiri_session=${randomBytes(32).toString("base64url")}` })))).status, 401);
  });
});

describe("SAFIRI_AUTH_MODE=required", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  it("business routes answer 401 without a session; health and traveller links stay open", async () => {
    const id = "TRIP-000001";
    const checks: Array<[string, Promise<Response>]> = [
      ["trips", tripsRoute.GET(request())],
      ["trip", tripRoute.GET(request(), params(id))],
      ["start", startRoute.POST(request({ prompt: "Trip to Durban", actorId: "USR-sipho" }))],
      ["advance", advanceRoute.POST(request({ opKey: "approve", actorId: "USR-tshabalala" }), params(id))],
      ["cart", cartRoute.PUT(request({ kind: "flight", booking: { amountZar: 1 } }, { method: "PUT" }), params(id))],
      ["export", exportRoute.GET(request(), params(id))],
      ["expenses", expensesRoute.GET(request())],
      ["resolve", resolveRoute.POST(request({ receiptId: "RCP-1", decision: "business" }))],
      ["audit", auditRoute.GET(request())],
      ["scenarios", scenariosRoute.GET(request())],
    ];
    for (const [name, pending] of checks) assert.equal((await read(await pending)).status, 401, name);
    assert.equal(store.db.state.trips.length, 0, "nothing was created");
    const health = await read(await healthRoute.GET(request()));
    assert.equal(health.status, 200);
    assert.equal(health.body.counts, undefined, "data volumes need a session");
    assert.equal((await read(await collectTokenRoute.GET(request(), { params: Promise.resolve({ token: "unknown" }) }))).status, 404,
      "collect links are token-only: an unknown token is 404, not 401");
  });

  it("the actor comes from the session: a forged actorId in the body is ignored", async () => {
    const { cookie } = await login("USR-sipho");
    const trip = await startScenario("02", cookie, "USR-mandla");
    assert.equal(trip.ownerId, "USR-sipho", "initiator is the session user, not the body's actorId");
    const forged = await advance(trip.id, { opKey: "approve", actorId: "USR-tshabalala" }, cookie);
    assert.equal(forged.status, 403, "Sipho cannot approve by naming his approver");
    const stored = store.db.state.trips.find((item) => item.id === trip.id)!;
    assert.equal(stored.stage, "approve");
    assert.equal(stored.approvals.length, 0);
  });

  it("someone else's trip is invisible: list filtered, detail/export/cart answer 404", async () => {
    const sipho = await login("USR-sipho");
    const trip = await startScenario("03", sipho.cookie);
    const outsider = await login(outsiderId());
    const list = await read(await tripsRoute.GET(request(undefined, { cookie: outsider.cookie })));
    assert.deepEqual(list.body.trips, []);
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: outsider.cookie }), params(trip.id)))).status, 404);
    assert.equal((await read(await exportRoute.GET(request(undefined, { cookie: outsider.cookie }), params(trip.id)))).status, 404);
    assert.equal((await read(await cartRoute.PUT(request({ kind: "flight", booking: { amountZar: 5 } }, { cookie: outsider.cookie, method: "PUT" }), params(trip.id)))).status, 404);
    assert.equal((await advance(trip.id, { opKey: "approve" }, outsider.cookie)).status, 404);
    const own = await read(await tripsRoute.GET(request(undefined, { cookie: sipho.cookie })));
    assert.deepEqual((own.body.trips as Trip[]).map((item) => item.id), [trip.id]);
  });

  it("only the recorded approver can decide each gate, and approvers can see what awaits them", async () => {
    const sipho = await login("USR-sipho");
    const trip = await startScenario("02", sipho.cookie);
    const head = await login("USR-tshabalala");
    const cfo = await login("USR-mandla");
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: head.cookie }), params(trip.id)))).status, 200);
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: cfo.cookie }), params(trip.id)))).status, 200);
    assert.equal((await advance(trip.id, { opKey: "approve", actorId: "USR-tshabalala" }, cfo.cookie)).status, 403, "CFO cannot take the department decision");
    assert.equal((await advance(trip.id, { opKey: "approve" }, head.cookie)).status, 200);
    assert.equal((await advance(trip.id, { opKey: "finance-approve", actorId: "USR-mandla" }, head.cookie)).status, 403, "department head cannot take the CFO decision");
    assert.equal((await advance(trip.id, { opKey: "finance-approve" }, sipho.cookie)).status, 403, "the traveller cannot approve");
    const done = await advance(trip.id, { opKey: "finance-approve" }, cfo.cookie);
    assert.equal(done.status, 200);
    const final = done.body.trip as Trip;
    assert.equal(final.stage, "distribute");
    assert.deepEqual(final.approvals.map((item) => item.approverId), ["USR-tshabalala", "USR-mandla"]);
    // A non-gate step belongs to the owner, not to an approver.
    assert.equal((await advance(trip.id, { opKey: "finish" }, head.cookie)).status, 403);
    assert.equal((await advance(trip.id, { opKey: "finish" }, sipho.cookie)).status, 200);
  });

  it("an on-behalf delegate can book for the grantor; without a grant the owner cannot be chosen", async () => {
    const naledi = await login("USR-naledi");
    const trip = await startScenario("04", naledi.cookie);
    assert.equal(trip.ownerId, "USR-mandla");
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: naledi.cookie }), params(trip.id)))).status, 200);
    const sipho = await login("USR-sipho");
    const fixture = scenarios.find((scenario) => scenario.id === "04")!;
    const spoof = await read(await startRoute.POST(request({
      prompt: fixture.seedPrompt, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip),
    }, { cookie: sipho.cookie })));
    assert.equal(spoof.status, 403);
  });

  it("finance sees expense work and receipts but not other people's bookings; audit is compliance-only", async () => {
    const sipho = await login("USR-sipho");
    const booking = await startScenario("03", sipho.cookie);
    const expense = await startScenario("06", sipho.cookie);
    const finance = await login("USR-finance");
    const list = await read(await tripsRoute.GET(request(undefined, { cookie: finance.cookie })));
    assert.deepEqual((list.body.trips as Trip[]).map((trip) => trip.id), [expense.id]);
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: finance.cookie }), params(booking.id)))).status, 404);
    const receipts = await read(await expensesRoute.GET(request(undefined, { cookie: finance.cookie })));
    assert.ok((receipts.body.receipts as unknown[]).length > 0);
    assert.equal((await read(await auditRoute.GET(request(undefined, { cookie: finance.cookie })))).status, 200);
    assert.equal((await read(await auditRoute.GET(request(undefined, { cookie: sipho.cookie })))).status, 403);

    const outsider = await login(outsiderId());
    const none = await read(await expensesRoute.GET(request(undefined, { cookie: outsider.cookie })));
    assert.deepEqual(none.body.receipts, []);
    const receipt = store.db.state.receipts.find((item) => item.tripId === expense.id)!;
    assert.equal((await read(await resolveRoute.POST(request({ receiptId: receipt.id, decision: "personal" }, { cookie: outsider.cookie })))).status, 404);
    const resolved = await read(await resolveRoute.POST(request({ receiptId: receipt.id, decision: "business", actorId: "USR-mandla" }, { cookie: finance.cookie })));
    assert.equal(resolved.status, 200);
    assert.equal(store.db.state.auditLog.at(-1)?.actorId, "USR-finance", "audit records the session user, not the body");
  });

  it("a state-changing request from another origin is rejected", async () => {
    const { cookie } = await login("USR-sipho");
    const response = await startRoute.POST(request({ prompt: "Trip to Durban" }, { cookie, headers: { origin: "https://evil.example" } }));
    assert.equal((await read(response)).status, 403);
    const sameSite = await startRoute.POST(request({ prompt: "Trip to Durban" }, { cookie, headers: { origin: "http://safiri.test" } }));
    assert.equal((await read(sameSite)).status, 200);
  });
});

describe("SAFIRI_AUTH_MODE=demo (default) keeps the presentation behaviour", () => {
  it("no session is needed and the body's actorId still selects the demo role", async () => {
    assert.equal(config.getAuthMode(), "demo");
    const trip = await startScenario("02");
    assert.equal(trip.ownerId, "USR-sipho");
    assert.equal((await advance(trip.id, { opKey: "approve", actorId: "USR-sipho" })).status, 403, "the runner's gate check is unchanged");
    assert.equal((await advance(trip.id, { opKey: "approve", actorId: "USR-tshabalala" })).status, 200);
    const done = await advance(trip.id, { opKey: "finance-approve", actorId: "USR-mandla" });
    assert.equal(done.status, 200);
    assert.equal((done.body.trip as Trip).stage, "distribute");
    const list = await read(await tripsRoute.GET(request()));
    assert.equal((list.body.trips as Trip[]).length, 1, "lists are not filtered");
    const health = await read(await healthRoute.GET(request()));
    assert.ok(health.body.counts, "health keeps its full payload");
    assert.equal(store.db.state.authSessions.length, 0);
  });
});

describe("required mode: tripSeed whitelist", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  const start = async (cookie: string | undefined, body: Record<string, unknown>) =>
    read(await startRoute.POST(request({ prompt: "Trip to Durban tomorrow, back the same day", ...body }, { cookie })));

  /** A paid, finished self-service booking owned by the signed-in user. */
  async function finishedBooking(cookie: string): Promise<Trip> {
    const trip = await startScenario("01", cookie);
    assert.equal((await advance(trip.id, { opKey: "confirm-booking" }, cookie)).status, 200);
    const done = await advance(trip.id, { opKey: "finish" }, cookie);
    assert.equal(done.status, 200);
    assert.equal((done.body.trip as Trip).stage, "done");
    return done.body.trip as Trip;
  }

  it("an expense claim can only point at a booking the caller operates; others answer 404", async () => {
    const sipho = await login("USR-sipho");
    const booking = await finishedBooking(sipho.cookie!);
    const outsider = await login(outsiderId());
    const before = store.db.state.trips.length;
    const hijack = await start(outsider.cookie, { pipeline: "expense", tripSeed: { sourceTripId: booking.id, seedReceipts: true } });
    assert.equal(hijack.status, 404, "same answer as a trip that does not exist");
    assert.deepEqual(hijack.body, (await start(outsider.cookie, { pipeline: "expense", tripSeed: { sourceTripId: "TRIP-999999" } })).body);
    assert.equal(store.db.state.trips.length, before, "nothing was created");
    assert.equal((await start(sipho.cookie, { tripSeed: { sourceTripId: booking.id } })).status, 400, "a booking cannot carry a source trip");

    const own = await start(sipho.cookie, { pipeline: "expense", tripSeed: { sourceTripId: booking.id, seedReceipts: true } });
    assert.equal(own.status, 200);
    assert.equal((own.body.trip as Trip).sourceTripId, booking.id);
    assert.equal((own.body.trip as Trip).ownerId, "USR-sipho");
    assert.equal((await start(sipho.cookie, { pipeline: "expense", tripSeed: { sourceTripId: booking.id } })).status, 409, "one claim per booking");
    const reuse = await read(await startExpenseRoute.POST(request({}, { cookie: sipho.cookie }), params(booking.id)));
    assert.equal((reuse.body.trip as Trip).id, (own.body.trip as Trip).id, "start-expense reuses the owner's own claim");
  });

  it("start-expense never hands back a claim someone else linked to the booking", async () => {
    const sipho = await login("USR-sipho");
    const booking = await finishedBooking(sipho.cookie!);
    // A foreign claim as it could exist from before this fix.
    const foreign = structuredClone(booking);
    Object.assign(foreign, { id: "TRIP-foreign", pipeline: "expense", stage: "match", ownerId: outsiderId(), travellerIds: [outsiderId()], sourceTripId: booking.id, paymentRecord: undefined });
    store.db.state.trips.push(foreign);
    const result = await read(await startExpenseRoute.POST(request({}, { cookie: sipho.cookie }), params(booking.id)));
    assert.equal(result.status, 200);
    const claim = result.body.trip as Trip;
    assert.notEqual(claim.id, "TRIP-foreign");
    assert.equal(claim.ownerId, "USR-sipho");
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: sipho.cookie }), params(claim.id)))).status, 200, "the owner can open their claim");
  });

  it("a trip is charged only to its owner's cost centre", async () => {
    const sipho = await login("USR-sipho");
    const own = userOf("USR-sipho").costCentreId;
    const other = store.db.state.costCentres.find((centre) => centre.id !== own)!.id;
    const refused = await start(sipho.cookie, { tripSeed: { costCentreId: other } });
    assert.equal(refused.status, 403);
    assert.match(String(refused.body.error), /cost centre/);
    assert.equal(((await start(sipho.cookie, { tripSeed: { costCentreId: own } })).body.trip as Trip).costCentreId, own);
    assert.equal(((await start(sipho.cookie, {})).body.trip as Trip).costCentreId, own);
    // On behalf: the grantor's cost centre, not the delegate's.
    userOf("USR-naledi").costCentreId = own;
    const naledi = await login("USR-naledi");
    const behalf = await start(naledi.cookie, { tripSeed: { ownerId: "USR-mandla" } });
    assert.equal(behalf.status, 200);
    assert.equal((behalf.body.trip as Trip).costCentreId, userOf("USR-mandla").costCentreId);
    assert.deepEqual((behalf.body.trip as Trip).travellerIds, ["USR-mandla"], "the grantor travels, not the delegate");
    assert.equal((await start(naledi.cookie, { tripSeed: { ownerId: "USR-mandla", costCentreId: own } })).status, 403);
  });

  it("travellers must be active members of the same organisation", async () => {
    const sipho = await login("USR-sipho");
    const colleague = outsiderId();
    store.db.state.users.push({ ...structuredClone(userOf(colleague)), id: "USR-foreign", orgId: "ORG-elsewhere", email: "x@elsewhere.example" });
    const retired = store.db.state.users.find((user) => /^USR-\d+$/.test(user.id) && user.id !== colleague && user.department === userOf("USR-sipho").department)!;
    retired.deactivatedAt = new Date().toISOString();
    for (const travellerIds of [["USR-sipho", "USR-foreign"], ["USR-sipho", retired.id], ["USR-nobody"], [], ["USR-sipho", "USR-sipho"], "USR-sipho"]) {
      assert.equal((await start(sipho.cookie, { tripSeed: { travellerIds } })).status, 400, JSON.stringify(travellerIds));
    }
    const group = await start(sipho.cookie, { tripSeed: { travellerIds: ["USR-sipho", colleague] } });
    assert.equal(group.status, 200);
    const fellow = await login(colleague);
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: fellow.cookie }), params((group.body.trip as Trip).id)))).status, 200, "a fellow traveller sees the trip");
    // paxCount picks only active colleagues.
    const team = await start(sipho.cookie, { tripSeed: { paxCount: 5 } });
    const ids = (team.body.trip as Trip).travellerIds;
    assert.equal(ids.length, 5);
    assert.equal(ids.includes(retired.id), false);
    assert.equal((await start(sipho.cookie, { tripSeed: { paxCount: 500 } })).status, 400);
  });

  it("server-owned fields cannot be supplied and client legs are reduced to their price fields", async () => {
    const sipho = await login("USR-sipho");
    const result = await start(sipho.cookie, { tripSeed: {
      status: "booked", stage: "distribute", totalZar: 1, approvedCapZar: 999_999, orgId: "ORG-elsewhere",
      paymentRecord: { chargedZar: 1, cardLast4: "4242", settledAt: "2026-01-01", reference: "PAY-X" },
      approvals: [{ stepId: "approve", approverId: "USR-tshabalala", decision: "approve", decidedAt: "2026-01-01" }],
      approvalWorkflow: { kind: "single", steps: [{ key: "approve", actorId: "USR-sipho", actorName: "Me", roleLabel: "Manager" }] },
      origin: "JNB", destination: "Durban", startDate: "2026-09-16", endDate: "2026-09-16",
      bookings: [{ kind: "flight", vendor: "FlySafair", amountZar: 920, vatZar: 120, reference: "PNR-FAKE", status: "confirmed", heldUntil: "2099-01-01" }],
    } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const trip = result.body.trip as Trip;
    assert.equal(trip.paymentRecord, undefined);
    assert.equal(trip.orgId, userOf("USR-sipho").orgId);
    assert.deepEqual(trip.approvals.filter((item) => item.approverId === "USR-tshabalala"), []);
    assert.notEqual(trip.approvalWorkflow?.steps.find((step) => step.key === "approve")?.actorId, "USR-sipho", "the route comes from policy");
    assert.ok(trip.bookings.every((leg) => !leg.reference && leg.status !== "confirmed" && !leg.heldUntil));
    assert.equal(trip.approvedCapZar ?? 0, 0);
    for (const tripSeed of [
      { bookings: [{ kind: "spaceship", vendor: "X", amountZar: 1 }] },
      { bookings: [{ kind: "flight", vendor: "X", amountZar: -5 }] },
      { startDate: "next tuesday" },
      { approvalWorkflow: { kind: "none" } },
      { seedReceipts: true },
      { ownerId: "USR-mandla" },
      { brief: "free text" },
    ]) {
      const refused = await start(sipho.cookie, { tripSeed });
      assert.ok([400, 403].includes(refused.status), `${JSON.stringify(tripSeed)} → ${refused.status}`);
    }
  });

  it("demo mode still passes scenario seeds through unchanged", async () => {
    delete process.env.SAFIRI_AUTH_MODE;
    const other = store.db.state.costCentres.find((centre) => centre.id !== userOf("USR-sipho").costCentreId)!.id;
    const trip = (await start(undefined, { actorId: "USR-sipho", tripSeed: { costCentreId: other } })).body.trip as Trip;
    assert.equal(trip.costCentreId, other, "demo keeps the presentation's existing behaviour");
  });
});
