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
let collectRoute: typeof import("../app/api/trips/[id]/collect/route");
let clarifyRoute: typeof import("../app/api/trips/[id]/clarify/route");
let adminUsersRoute: typeof import("../app/api/admin/users/route");
let adminUserRoute: typeof import("../app/api/admin/users/[id]/route");
let deactivateRoute: typeof import("../app/api/admin/users/[id]/deactivate/route");
let inviteRoute: typeof import("../app/api/admin/users/[id]/invite/route");
let reassignRoute: typeof import("../app/api/admin/trips/[id]/reassign/route");
let access: typeof import("../lib/auth/access");
let travellersLib: typeof import("../lib/auth/travellers");
let adminLib: typeof import("../lib/auth/admin");
let createOrgScript: typeof import("../scripts/create-org");
let createAdminScript: typeof import("../scripts/create-admin");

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
  collectRoute = await import("../app/api/trips/[id]/collect/route");
  clarifyRoute = await import("../app/api/trips/[id]/clarify/route");
  adminUsersRoute = await import("../app/api/admin/users/route");
  adminUserRoute = await import("../app/api/admin/users/[id]/route");
  deactivateRoute = await import("../app/api/admin/users/[id]/deactivate/route");
  inviteRoute = await import("../app/api/admin/users/[id]/invite/route");
  reassignRoute = await import("../app/api/admin/trips/[id]/reassign/route");
  access = await import("../lib/auth/access");
  travellersLib = await import("../lib/auth/travellers");
  adminLib = await import("../lib/auth/admin");
  createOrgScript = await import("../scripts/create-org");
  createAdminScript = await import("../scripts/create-admin");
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

  it("behind a TLS proxy the cookie is Secure whenever SAFIRI_PUBLIC_URL is https", async () => {
    const saved = process.env.SAFIRI_PUBLIC_URL;
    try {
      process.env.SAFIRI_PUBLIC_URL = "https://safiri.example.com";
      // The app itself sees plain http from the proxy; the public address decides.
      const secure = await login("USR-sipho");
      assert.match(secure.setCookie ?? "", /; HttpOnly; SameSite=Lax; Max-Age=43200; Secure$/);
      const cleared = await logoutRoute.POST(request({}, { cookie: secure.cookie }));
      assert.match(cleared.headers.get("set-cookie") ?? "", /Max-Age=0; Secure$/, "the clearing cookie matches, or browsers keep the old one");
      await read(cleared);
      process.env.SAFIRI_PUBLIC_URL = "http://127.0.0.1:3000";
      assert.doesNotMatch((await login("USR-sipho")).setCookie ?? "", /Secure/, "plain http address outside production");
      process.env.SAFIRI_PUBLIC_URL = "not a url";
      assert.equal((await login("USR-sipho")).status, 200, "an invalid address never breaks sign-in");
    } finally {
      if (saved === undefined) delete process.env.SAFIRI_PUBLIC_URL;
      else process.env.SAFIRI_PUBLIC_URL = saved;
    }
  });

  it("the per-client limit keys on the address our proxy wrote, not on what the client put in X-Forwarded-For", async () => {
    const attempt = (forwardedFor: string, n: number) => loginRoute.POST(request(
      { email: `nobody-${n}@example.invalid`, password: "definitely-not-it-123" },
      { headers: { "x-forwarded-for": forwardedFor } },
    ));
    // A new forged first entry every time; the proxy-appended last entry is the same client.
    for (let n = 0; n < limiter.MAX_FAILURES_PER_CLIENT; n++) {
      assert.equal((await read(await attempt(`198.51.100.${n}, 203.0.113.7`, n))).status, 401);
    }
    assert.equal((await read(await attempt("192.0.2.99, 203.0.113.7", 999))).status, 429, "rotating the forged entry does not escape the limit");
    assert.equal((await read(await attempt("203.0.113.7, 203.0.113.8", 1000))).status, 401, "another client is unaffected");

    const saved = process.env.SAFIRI_TRUSTED_PROXY_HOPS;
    try {
      const req = (value: string) => new Request("http://safiri.test/api", { headers: { "x-forwarded-for": value } });
      assert.equal(limiter.clientKeyFor(req("1.1.1.1, 2.2.2.2, 3.3.3.3")), "3.3.3.3", "default: one reverse proxy");
      process.env.SAFIRI_TRUSTED_PROXY_HOPS = "2";
      assert.equal(limiter.clientKeyFor(req("1.1.1.1, 2.2.2.2, 3.3.3.3")), "2.2.2.2", "CDN in front of the proxy");
      assert.equal(limiter.clientKeyFor(req("2.2.2.2")), "2.2.2.2", "fewer entries than hops");
      assert.equal(limiter.clientKeyFor(new Request("http://safiri.test/api")), "local");
      process.env.SAFIRI_TRUSTED_PROXY_HOPS = "zero";
      assert.throws(() => limiter.clientKeyFor(req("1.1.1.1")), /SAFIRI_TRUSTED_PROXY_HOPS/);
    } finally {
      if (saved === undefined) delete process.env.SAFIRI_TRUSTED_PROXY_HOPS;
      else process.env.SAFIRI_TRUSTED_PROXY_HOPS = saved;
    }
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

  it("sign out everywhere ends every session of the person, and only theirs", async () => {
    const one = await login("USR-sipho");
    const two = await login("USR-sipho");
    const other = await login("USR-mandla");
    const response = await logoutRoute.POST(request({ everywhere: true }, { cookie: one.cookie }));
    assert.match(response.headers.get("set-cookie") ?? "", /safiri_session=; .*Max-Age=0/);
    const result = await read(response);
    assert.deepEqual([result.status, result.body], [200, { ok: true, ended: 2 }]);
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: one.cookie })))).status, 401);
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: two.cookie })))).status, 401, "the other browser is signed out too");
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: other.cookie })))).status, 200, "other people stay signed in");
    const entry = store.db.state.auditLog.find((item) => item.action === "auth:logout-everywhere")!;
    assert.deepEqual([entry.actorId, entry.payload], ["USR-sipho", { sessionsEnded: 2 }]);
    // Without a session there is nobody to sign out everywhere.
    const anonymous = await read(await logoutRoute.POST(request({ everywhere: true })));
    assert.deepEqual([anonymous.status, anonymous.body], [200, { ok: true, ended: 0 }]);
  });

  it("a new setup link from an administrator, or a role change, ends the person's sessions", async () => {
    const sipho = userOf("USR-sipho");
    const adminId = "USR-auth-admin";
    store.db.state.users.push({ ...structuredClone(sipho), id: adminId, email: "auth-admin@safiri.test", role: "admin", managerId: undefined, onBehalfGrants: undefined });
    const secret = randomBytes(18).toString("base64url");
    passwords.set(adminId, secret);
    store.db.state.credentials.push({ userId: adminId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
    const admin = await login(adminId);

    const before = await login("USR-sipho");
    const other = await login("USR-mandla");
    const invited = await read(await inviteRoute.POST(request({}, { cookie: admin.cookie }), params("USR-sipho")));
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: before.cookie })))).status, 401, "a new setup link signs the person out");
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: other.cookie })))).status, 200);
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: admin.cookie })))).status, 200, "the administrator stays signed in");

    const mandla = await login("USR-mandla");
    const changed = await read(await adminUserRoute.PATCH(request({ role: "manager" }, { cookie: admin.cookie, method: "PATCH" }), params("USR-mandla")));
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: mandla.cookie })))).status, 401, "a session opened under the old role ends");
    const again = await login("USR-mandla");
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: again.cookie })))).status, 200, "signing in again works under the new role");
    const unchanged = await read(await adminUserRoute.PATCH(request({ department: "Treasury" }, { cookie: admin.cookie, method: "PATCH" }), params("USR-mandla")));
    assert.equal(unchanged.status, 200);
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: again.cookie })))).status, 200, "other changes keep the session");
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
    assert.equal(final.stage, "done", "delivered and closed by itself");
    assert.deepEqual(final.approvals.map((item) => item.approverId), ["USR-tshabalala", "USR-mandla"]);
    // A non-gate step belongs to the owner, not to an approver.
    const ask = { opKey: "request-cancellation", expectedStage: "done", args: { reason: "The client cancelled the meeting." } };
    assert.equal((await advance(trip.id, ask, head.cookie)).status, 403);
    assert.equal((await advance(trip.id, ask, sipho.cookie)).status, 200);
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
    // Sample receipts exist only in the demonstration; stage the claim there.
    delete process.env.SAFIRI_AUTH_MODE;
    const expense = await startScenario("06");
    process.env.SAFIRI_AUTH_MODE = "required";
    const finance = await login("USR-finance");
    // D4: a claim's receipts reach finance once the owner submits it.
    const draft = await read(await expensesRoute.GET(request(undefined, { cookie: finance.cookie })));
    assert.equal((draft.body.receipts as unknown[]).length, 0, "a draft claim's receipts are not finance's");
    delete process.env.SAFIRI_AUTH_MODE;
    assert.equal((await advance(expense.id, { opKey: "review-flags", actorId: expense.ownerId, expectedStage: "match" })).status, 200);
    process.env.SAFIRI_AUTH_MODE = "required";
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
    assert.equal((done.body.trip as Trip).stage, "done");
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
    const done = await advance(trip.id, { opKey: "confirm-booking" }, cookie);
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

    const own = await start(sipho.cookie, { pipeline: "expense", tripSeed: { sourceTripId: booking.id } });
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

/* ------------------------------------------------------------------ */
/* Round 3: organisation isolation, traveller view, tightened entries  */
/* ------------------------------------------------------------------ */

/** A second tenant made by the real create-org script, with three signed-in-able people. */
async function secondOrg() {
  const { organization, costCentre } = await createOrgScript.createOrg({ name: "Kilimanjaro Freight", country: "KE" });
  const make = async (key: string, role: import("../lib/db/schema").Role) => {
    const user = {
      id: `USR-kf-${key}`, orgId: organization.id, email: `${key}@kilimanjaro.example`,
      firstName: key, lastName: "Kf", role, tier: 1 as const, costCentreId: costCentre.id, department: "Logistics",
    };
    store.db.state.users.push(user);
    const secret = randomBytes(18).toString("base64url");
    passwords.set(user.id, secret);
    store.db.state.credentials.push({ userId: user.id, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
    return user;
  };
  return { organization, costCentre, admin: await make("admin", "admin"), finance: await make("finance", "finance"), employee: await make("employee", "employee") };
}

const start = async (cookie: string | undefined, body: Record<string, unknown>) =>
  read(await startRoute.POST(request({ prompt: "Trip to Durban tomorrow, back the same day", ...body }, { cookie })));
const MONEY_KEY = /zar|amount|price|cost|total|vat|charge|payment|budget|fare|cap\b|approv|polic|card|note|prompt|stageOutputs|conversation|passportEnc|extracted/i;

/** Every key anywhere in a JSON value. */
function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => allKeys(item, out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { out.push(key); allKeys(item, out); }
  return out;
}

function assertNoMoney(body: unknown, trip: Trip, label: string) {
  const keys = allKeys(body).filter((key) => MONEY_KEY.test(key));
  assert.deepEqual(keys, [], `${label}: no money/approval keys`);
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const stored = store.db.state.trips.find((item) => item.id === trip.id)!;
  const amounts = new Set([stored.totalZar, ...stored.bookings.flatMap((leg) => [leg.amountZar, leg.vatZar]), stored.paymentRecord?.chargedZar]
    .filter((amount): amount is number => typeof amount === "number" && amount >= 100));
  for (const amount of amounts) {
    for (const form of [String(amount), amount.toLocaleString("en-ZA"), amount.toFixed(2)]) {
      assert.equal(text.includes(form), false, `${label}: amount ${form} must not appear`);
    }
  }
  assert.doesNotMatch(text, /ZAR|R\s?\d/, `${label}: no currency`);
  if (stored.paymentRecord) {
    assert.equal(text.includes(stored.paymentRecord.reference), false, `${label}: no payment reference`);
    assert.equal(text.includes(stored.paymentRecord.cardLast4), false, `${label}: no card digits`);
  }
}

describe("required mode: organisation isolation", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  it("another organisation's trips, receipts and audit entries do not exist for its admin, finance or staff", async () => {
    const sipho = await login("USR-sipho");
    const trip = await startScenario("03", sipho.cookie);
    delete process.env.SAFIRI_AUTH_MODE;
    const expense = await startScenario("06");
    process.env.SAFIRI_AUTH_MODE = "required";
    const b = await secondOrg();
    for (const person of [b.admin, b.finance, b.employee]) {
      const { cookie } = await login(person.id);
      const missing = await read(await tripRoute.GET(request(undefined, { cookie }), params("TRIP-does-not-exist")));
      for (const id of [trip.id, expense.id]) {
        const got = await read(await tripRoute.GET(request(undefined, { cookie }), params(id)));
        assert.deepEqual(got, missing, `${person.role}: another tenant's trip answers exactly like a missing one`);
        assert.equal((await read(await exportRoute.GET(request(undefined, { cookie }), params(id)))).status, 404);
        assert.equal((await read(await cartRoute.GET(request(undefined, { cookie }), params(id)))).status, 404);
        assert.equal((await read(await collectRoute.GET(request(undefined, { cookie }), params(id)))).status, 404);
        assert.equal((await read(await collectRoute.POST(request({}, { cookie }), params(id)))).status, 404);
        assert.equal((await read(await clarifyRoute.POST(request({ reply: "x" }, { cookie }), params(id)))).status, 404);
        assert.equal((await read(await startExpenseRoute.POST(request({}, { cookie }), params(id)))).status, 404);
        assert.equal((await read(await cartRoute.PUT(request({ kind: "flight", booking: { amountZar: 5 } }, { cookie, method: "PUT" }), params(id)))).status, 404);
        for (const opKey of ["approve", "finance-approve", "decline", "confirm-plan", "review-flags"]) {
          assert.deepEqual(await advance(id, { opKey }, cookie), await advance("TRIP-does-not-exist", { opKey }, cookie), `${person.role} ${opKey}`);
        }
      }
      assert.deepEqual((await read(await tripsRoute.GET(request(undefined, { cookie })))).body.trips, []);
      const receipts = await read(await expensesRoute.GET(request(undefined, { cookie })));
      assert.deepEqual([receipts.body.receipts, receipts.body.vatInvoices], [[], []]);
      const receipt = store.db.state.receipts.find((item) => item.tripId === expense.id)!;
      assert.equal((await read(await resolveRoute.POST(request({ receiptId: receipt.id, decision: "business" }, { cookie })))).status, 404);
      assert.equal((await start(cookie, { pipeline: "expense", tripSeed: { sourceTripId: trip.id } })).status, 404);
      assert.equal((await start(cookie, { tripSeed: { ownerId: "USR-sipho" } })).status, 403);
      assert.equal((await start(cookie, { tripSeed: { travellerIds: [person.id, "USR-sipho"] } })).status, 400);
    }
    const ownAudit = await read(await auditRoute.GET(request(undefined, { cookie: (await login(b.admin.id)).cookie })));
    assert.equal(ownAudit.status, 200);
    const entries = ownAudit.body.entries as Array<{ orgId: string }>;
    assert.ok(entries.length > 0);
    assert.ok(entries.every((entry) => entry.orgId === b.organization.id), "only the tenant's own audit entries");
    assert.equal(ownAudit.body.brokenAt, undefined, "chain positions across tenants are not disclosed");
    // The original tenant still sees its own work.
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: sipho.cookie }), params(trip.id)))).status, 200);
  });

  it("approvers, grants and people of another organisation have no effect", async () => {
    const sipho = await login("USR-sipho");
    const trip = await startScenario("02", sipho.cookie);
    const b = await secondOrg();
    // Even a forged workflow step naming an outsider does not let them act or see.
    const stored = store.db.state.trips.find((item) => item.id === trip.id)!;
    stored.approvalWorkflow!.steps[0].actorId = b.admin.id;
    const outsider = await login(b.admin.id);
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: outsider.cookie }), params(trip.id)))).status, 404);
    assert.equal((await advance(trip.id, { opKey: "approve" }, outsider.cookie)).status, 404);
    assert.equal(store.db.state.trips.find((item) => item.id === trip.id)!.approvals.length, 0);
    // A grant from a person of another organisation is not a grant.
    const user = store.db.state.users.find((candidate) => candidate.id === b.employee.id)!;
    user.onBehalfGrants = [{ id: "PRM-x", granteeId: user.id, grantorId: "USR-sipho", validUntil: "2099-01-01" }];
    assert.equal(access.holdsGrantFrom(user, "USR-sipho"), false);
    const delegate = await login(b.employee.id);
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: delegate.cookie }), params(trip.id)))).status, 404);
    assert.equal((await start(delegate.cookie, { tripSeed: { ownerId: "USR-sipho" } })).status, 403);
  });

  it("admin endpoints cannot read or change people or trips of another organisation", async () => {
    const sipho = await login("USR-sipho");
    const trip = await startScenario("03", sipho.cookie);
    const b = await secondOrg();
    const { cookie } = await login(b.admin.id);
    const missing = await read(await adminUserRoute.GET(request(undefined, { cookie }), params("USR-nobody")));
    assert.equal(missing.status, 404);
    assert.deepEqual(await read(await adminUserRoute.GET(request(undefined, { cookie }), params("USR-sipho"))), missing);
    assert.equal((await read(await adminUserRoute.PATCH(request({ role: "admin" }, { cookie, method: "PATCH" }), params("USR-sipho")))).status, 404);
    assert.equal((await read(await deactivateRoute.POST(request({}, { cookie }), params("USR-sipho")))).status, 404);
    assert.equal((await read(await inviteRoute.POST(request({}, { cookie }), params("USR-sipho")))).status, 404);
    assert.equal((await read(await reassignRoute.POST(request({ toUserId: b.employee.id, reason: "take over" }, { cookie }), params(trip.id)))).status, 404);
    const list = await read(await adminUsersRoute.GET(request(undefined, { cookie })));
    assert.ok((list.body.users as Array<{ id: string }>).every((user) => user.id.startsWith("USR-kf-")));
    assert.equal(userOf("USR-sipho").role, "director");
    assert.equal(userOf("USR-sipho").deactivatedAt, undefined);
  });

  it("a taken email gets the same neutral answer whether it belongs to this organisation or another", async () => {
    const b = await secondOrg();
    const { cookie } = await login(b.admin.id);
    const create = (email: string) => adminUsersRoute.POST(request({
      email, firstName: "New", lastName: "Person", role: "employee", department: "Logistics", costCentreId: b.costCentre.id,
    }, { cookie }));
    const otherTenant = await read(await create(userOf("USR-sipho").email));
    const sameTenant = await read(await create(b.employee.email));
    assert.equal(otherTenant.status, 409);
    assert.deepEqual(otherTenant, sameTenant);
    assert.equal(otherTenant.body.error, adminLib.EMAIL_UNAVAILABLE);
    assert.doesNotMatch(String(otherTenant.body.error), /exist|another organi|other organi/i);
  });

  it("create-org makes a usable tenant; without approval settings submission is refused as approval_routing_unresolved", async () => {
    await assert.rejects(createOrgScript.createOrg({ name: "Bad", country: "US" }), /country/);
    const created = await createOrgScript.createOrg({ name: "Sahel Energy", country: "NG", vatRegistered: true, costCentreCode: "ops", budgetZar: "250000" });
    assert.equal(created.organization.id, "ORG-sahel-energy");
    assert.equal(created.organization.approvalPolicy, undefined);
    assert.deepEqual([created.legalEntity.orgId, created.costCentre.orgId, created.costCentre.legalEntityId], [created.organization.id, created.organization.id, created.legalEntity.id]);
    assert.equal(created.costCentre.code, "OPS");
    await assert.rejects(createOrgScript.createOrg({ name: "Sahel Energy", country: "NG" }), /already exists/);
    assert.ok(store.db.state.auditLog.some((entry) => entry.action === "org:create" && entry.orgId === created.organization.id));
    assert.throws(() => createOrgScript.parseArgs(["--name", "X", "--country", "ZA", "--password", "secret"]), /Unknown argument/);

    const admin = await createAdminScript.createAdmin({ email: "first.admin@sahel.example", orgId: created.organization.id, firstName: "First", lastName: "Admin" });
    assert.equal(admin.user.orgId, created.organization.id);
    assert.equal(store.db.state.costCentres.find((centre) => centre.id === created.costCentre.id)!.ownerId, admin.user.id, "the first admin owns the new cost centre");

    // An employee of the new tenant cannot get a trip routed anywhere yet.
    store.db.state.users.push({ id: "USR-sahel-1", orgId: created.organization.id, email: "e@sahel.example", firstName: "E", lastName: "S", role: "employee", tier: 1, costCentreId: created.costCentre.id, department: "Ops", managerId: admin.user.id });
    const secret = randomBytes(18).toString("base64url");
    passwords.set("USR-sahel-1", secret);
    store.db.state.credentials.push({ userId: "USR-sahel-1", passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
    const { cookie } = await login("USR-sahel-1");
    const scenario = scenarios.find((item) => item.id === "05")!;
    const started = await start(cookie, { prompt: scenario.seedPrompt, tripSeed: { origin: "JNB", destination: "Cape Town", startDate: "2026-09-22", endDate: "2026-09-24", bookings: [{ kind: "flight", vendor: "FlySafair", amountZar: 1500 }], approvalWorkflow: { kind: "dual" } } });
    let refusal = started;
    if (started.status === 200) {
      const trip = started.body.trip as Trip;
      assert.equal(trip.orgId, created.organization.id);
      refusal = await advance(trip.id, { opKey: "confirm-plan" }, cookie);
    }
    assert.equal(refusal.status, 409, JSON.stringify(refusal.body));
    assert.equal(refusal.body.code, "approval_routing_unresolved");
  });
});

describe("required mode: traveller-only view", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  async function groupTripWithTraveller() {
    const sipho = await login("USR-sipho");
    let trip = await startScenario("03", sipho.cookie);
    const fellowId = trip.travellerIds.find((id) => id !== "USR-sipho" && !["USR-tshabalala", "USR-mandla"].includes(id))!;
    const fellow = userOf(fellowId);
    fellow.passportEnc = "enc:fellow";
    const secret = randomBytes(18).toString("base64url");
    passwords.set(fellowId, secret);
    store.db.state.credentials.push({ userId: fellowId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
    return { sipho, trip, fellow: await login(fellowId), fellowId };
  }

  it("a fellow traveller reads the itinerary with no amounts, approvals, policy or other people's documents", async () => {
    const { sipho, trip: started, fellow, fellowId } = await groupTripWithTraveller();
    // Before and after approval, booking and payment.
    const approver = started.approvalWorkflow!.steps.find((step) => step.key === "approve")!.actorId;
    for (const phase of ["proposed", "paid"]) {
      if (phase === "paid") {
        const approved = await advance(started.id, { opKey: "approve", note: "Budget OK, R 29 860 approved" }, (await login(approver)).cookie);
        assert.equal(approved.status, 200, JSON.stringify(approved.body));
        assert.ok(store.db.state.trips.find((item) => item.id === started.id)!.paymentRecord, "the trip is paid");
      }
      const detail = await read(await tripRoute.GET(request(undefined, { cookie: fellow.cookie }), params(started.id)));
      assert.equal(detail.status, 200);
      const view = detail.body.trip as Record<string, unknown>;
      assert.equal(view.view, "traveller");
      assert.deepEqual(Object.keys(detail.body), ["trip"], "no approval preview or other extras");
      assertNoMoney(detail.body, started, `detail (${phase})`);
      assert.ok((view.bookings as unknown[]).length > 0, "the itinerary itself is there");
      const travellers = view.travellers as Array<Record<string, unknown>>;
      assert.equal(travellers.length, 5);
      assert.deepEqual(travellers.filter((item) => "hasPassport" in item).map((item) => item.id), [fellowId], "only their own document status");
      const list = await read(await tripsRoute.GET(request(undefined, { cookie: fellow.cookie })));
      assertNoMoney(list.body, started, `list (${phase})`);
      for (const format of ["itinerary", "calendar"]) {
        const response = await exportRoute.GET(new Request(`http://safiri.test/api?format=${format}`, { headers: { cookie: fellow.cookie! } }), params(started.id));
        assert.equal(response.status, 200);
        const text = await response.text();
        seenBodies.push(text);
        assert.match(text, /Cape Town/);
        assertNoMoney(text, started, `${format} export (${phase})`);
      }
    }
    // Money-bearing and organiser routes are closed to them.
    assert.equal((await read(await cartRoute.GET(request(undefined, { cookie: fellow.cookie }), params(started.id)))).status, 403);
    assert.equal((await read(await collectRoute.GET(request(undefined, { cookie: fellow.cookie }), params(started.id)))).status, 403);
    assert.deepEqual((await read(await expensesRoute.GET(request(undefined, { cookie: fellow.cookie })))).body.receipts, []);
    // The owner still gets everything.
    const full = await read(await tripRoute.GET(request(undefined, { cookie: sipho.cookie }), params(started.id)));
    assert.equal((full.body.trip as Trip).totalZar > 0, true);
    const fullExport = await (await exportRoute.GET(new Request("http://safiri.test/api", { headers: { cookie: sipho.cookie! } }), params(started.id))).text();
    assert.match(fullExport, /ZAR/);
  });

  it("the traveller sees their own information-collection status only", async () => {
    const { sipho, trip, fellow, fellowId } = await groupTripWithTraveller();
    userOf(fellowId).passportEnc = undefined;
    assert.equal((await read(await collectRoute.POST(request({}, { cookie: sipho.cookie }), params(trip.id)))).status, 200);
    const view = (await read(await tripRoute.GET(request(undefined, { cookie: fellow.cookie }), params(trip.id)))).body.trip as Record<string, unknown>;
    assert.deepEqual(view.myInfoCollection, { status: "pending" });
    assert.doesNotMatch(JSON.stringify(view), /token|collect\//, "no share links");
  });
});

describe("required mode: tightened entries", () => {
  beforeEach(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  it("sample receipts are refused with an explanation; the scenario 06 card cannot create them", async () => {
    const { cookie } = await login("USR-sipho");
    const fixture = scenarios.find((item) => item.id === "06")!;
    const before = store.db.state.receipts.length;
    const refused = await start(cookie, { prompt: fixture.seedPrompt, pipeline: "expense", tripSeed: structuredClone(fixture.seedTrip) });
    assert.equal(refused.status, 403);
    assert.match(String(refused.body.error), /Sample receipts/);
    assert.equal(store.db.state.receipts.length, before);
    assert.equal((await start(cookie, { pipeline: "expense", tripSeed: { seedReceipts: false } })).status, 200);
  });

  it("deterministic and strict from the body are ignored", () => {
    const required = { required: true as const, user: userOf("USR-sipho") };
    assert.deepEqual(access.pipelineFlags(required, { deterministic: true, strict: true }), { deterministic: undefined, strict: undefined });
    assert.deepEqual(access.pipelineFlags({ required: false }, { deterministic: true, strict: false }), { deterministic: true, strict: false });
  });

  it("colleagues the runner adds for a party size are never deactivated or from another organisation", async () => {
    const sipho = userOf("USR-sipho");
    // Generated colleagues only (the named cast includes Sipho's manager).
    const peers = store.db.state.users.filter((user) => user.department === sipho.department && /^USR-\d+$/.test(user.id));
    // The runner takes the first colleagues in its own order; make the first ones unusable.
    peers[0].deactivatedAt = new Date().toISOString();
    peers[1].orgId = "ORG-elsewhere";
    const { cookie } = await login("USR-sipho");
    const fixture = scenarios.find((item) => item.id === "03")!;
    // No seed: the party size comes from the prompt ("Take 5 of my Risk team…").
    // Nobody is named, so nobody is picked (round 12 Z2): four seats wait to be named.
    const result = await start(cookie, { prompt: fixture.seedPrompt });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const trip = result.body.trip as Trip;
    assert.deepEqual(trip.travellerIds, ["USR-sipho"], "nobody is guessed");
    assert.equal((trip.travellerIds.length + (trip.unnamedTravellers ?? 0)), 5, "the party size is kept");
    // The runner's own choice (travelCompanions) skips unusable colleagues, so nothing needs replacing.
    assert.ok(!store.db.state.auditLog.some((entry) => entry.subjectId === trip.id && entry.action === "trip:travellers:replaced-unavailable"));
    for (const id of trip.travellerIds) {
      const user = store.db.state.users.find((candidate) => candidate.id === id)!;
      assert.equal(user.orgId, sipho.orgId, `${id} is in the organisation`);
      assert.equal(user.deactivatedAt, undefined, `${id} is active`);
    }
    // Direct check of the guard used after start and clarify.
    const draft = structuredClone(trip);
    draft.travellerIds = ["USR-sipho", peers[0].id, peers[1].id, "USR-sipho"];
    const change = travellersLib.repairTravellers(draft);
    assert.deepEqual(change.removed.sort(), [peers[0].id, peers[1].id].sort());
    assert.equal(draft.travellerIds.length, 3);
    assert.equal(new Set(draft.travellerIds).size, 3);
    assert.ok(draft.travellerIds.every((id) => { const user = userOf(id); return user.orgId === sipho.orgId && !user.deactivatedAt; }));
  });
});
