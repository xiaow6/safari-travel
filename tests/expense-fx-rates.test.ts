/**
 * Reference exchange rates (round 9, O3): the administrator's table, the
 * prefill lookup, and what a foreign-currency receipt records about its rand
 * amount. Real route handlers, sign-in required, in-memory data, network
 * blocked: Safiri contacts no rate service.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let ratesRoute: typeof import("../app/api/admin/fx-rates/route");
let lookupRoute: typeof import("../app/api/expenses/fx-rate/route");
let receiptsRoute: typeof import("../app/api/expenses/receipts/route");
let receiptRoute: typeof import("../app/api/expenses/receipts/[id]/route");
let expensesRoute: typeof import("../app/api/expenses/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-fx";
const OWNER = "USR-sipho";
const FINANCE = "USR-finance";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("FX tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  ratesRoute = await import("../app/api/admin/fx-rates/route");
  lookupRoute = await import("../app/api/expenses/fx-rate/route");
  receiptsRoute = await import("../app/api/expenses/receipts/route");
  receiptRoute = await import("../app/api/expenses/receipts/[id]/route");
  expensesRoute = await import("../app/api/expenses/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  store.db.state.users.push({
    id: ADMIN, orgId: ORG, role: "admin", tier: 3, email: "admin-fx@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  for (const userId of [ADMIN, OWNER, FINANCE]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "no exchange-rate service is contacted");
});

async function as(userId: string): Promise<string> {
  const cached = cookies.get(userId);
  if (cached) return cached;
  const user = store.db.state.users.find((candidate) => candidate.id === userId)!;
  const response = await loginRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: user.email, password: passwords.get(userId) }) }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  cookies.set(userId, cookie);
  return cookie;
}

async function read(response: Response): Promise<{ status: number; body: Record<string, any>; text: string }> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body, text };
}

const req = async (userId: string, method: string, body?: unknown, url = "http://safiri.test/api") =>
  new Request(url, { method, headers: { "content-type": "application/json", cookie: await as(userId) }, body: body === undefined ? undefined : JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function openClaim(): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === "06")!;
  process.env.SAFIRI_AUTH_MODE = "demo";
  try {
    const result = await read(await startRoute.POST(new Request("http://safiri.test/api", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: fixture.seedPrompt, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip), actorId: OWNER }),
    })));
    assert.ok(result.status < 300, result.text);
    return (result.body.trip ?? result.body) as Trip;
  } finally {
    process.env.SAFIRI_AUTH_MODE = "required";
  }
}

const setRates = async (body: Record<string, unknown>, userId = ADMIN) => read(await ratesRoute.PATCH(await req(userId, "PATCH", body)));
const lookup = async (query: string, userId = OWNER) => read(await lookupRoute.GET(await req(userId, "GET", undefined, `http://safiri.test/api/expenses/fx-rate?${query}`)));
const dinner = (tripId: string, extra: Record<string, unknown> = {}) => ({
  tripId, vendor: "Java House Nairobi", date: "2026-09-08", amount: 1200, currency: "KES", category: "meals", vatZar: 0,
  description: "Dinner with the partner team.", ...extra,
});

describe("reference rate table", () => {
  it("the administrator sets and removes daily rates; audited; stale saves refused; nothing is fetched", async () => {
    const empty = await read(await ratesRoute.GET(await req(ADMIN, "GET")));
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.rates, []);
    assert.equal(empty.body.updatedAt, null);
    assert.match(empty.body.source, /does not fetch/);

    const saved = await setRates({ updatedAt: null, set: [
      { currency: "KES", date: "2026-09-07", zarPerUnit: 0.1402 },
      { currency: "KES", date: "2026-09-01", zarPerUnit: 0.139 },
      { currency: "USD", date: "2026-09-07", zarPerUnit: 18.0525, note: "Bank's morning rate" },
    ] });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.changed, 3);
    assert.deepEqual(saved.body.latest, [{ currency: "KES", date: "2026-09-07", zarPerUnit: 0.1402 }, { currency: "USD", date: "2026-09-07", zarPerUnit: 18.0525 }]);
    assert.equal(saved.body.rates[0].date, "2026-09-07", "newest first per currency");

    const stale = await setRates({ updatedAt: null, set: [{ currency: "EUR", date: "2026-09-07", zarPerUnit: 19.6 }] });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "settings_changed");
    assert.equal(stale.body.current.rates.length, 3);

    const removed = await setRates({ updatedAt: saved.body.updatedAt, remove: [{ currency: "KES", date: "2026-09-01" }] });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.rates.length, 2);
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "admin:fx-rates:update");
    assert.equal(audit.length, 2);
    assert.deepEqual((audit[1].payload as any).changes, [{ currency: "KES", date: "2026-09-01", from: 0.139, to: null }]);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("validates rows and refuses everyone but administrators", async () => {
    for (const body of [
      { set: [{ currency: "ZAR", date: "2026-09-07", zarPerUnit: 1 }] },
      { set: [{ currency: "XYZ", date: "2026-09-07", zarPerUnit: 1 }] },
      { set: [{ currency: "USD", date: "2026-02-30", zarPerUnit: 18 }] },
      { set: [{ currency: "USD", date: "2026-09-07", zarPerUnit: 0 }] },
      { set: [{ currency: "USD", date: "2026-09-07", zarPerUnit: 18.1234567 }] },
      { set: [{ currency: "USD", date: "2026-09-07", zarPerUnit: 18, colour: "red" }] },
      { remove: [{ currency: "USD", date: "2026-09-07" }] },
      { set: [] },
      { rates: [] },
    ]) {
      assert.equal((await setRates({ updatedAt: null, ...body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await read(await ratesRoute.GET(await req(FINANCE, "GET")))).status, 403);
    assert.equal((await setRates({ updatedAt: null, set: [{ currency: "USD", date: "2026-09-07", zarPerUnit: 18 }] }, OWNER)).status, 403);
  });

  it("the lookup gives the latest rate on or before the date, within the look-back window", async () => {
    await setRates({ updatedAt: null, set: [{ currency: "USD", date: "2026-09-01", zarPerUnit: 18 }, { currency: "USD", date: "2026-09-07", zarPerUnit: 18.2 }] });
    const onDay = await lookup("currency=USD&date=2026-09-07&amount=100");
    assert.equal(onDay.status, 200, onDay.text);
    assert.deepEqual(onDay.body.rate, { zarPerUnit: 18.2, rateDate: "2026-09-07", ageDays: 0 });
    assert.equal(onDay.body.amountZar, 1820);
    assert.deepEqual((await lookup("currency=USD&date=2026-09-05")).body.rate, { zarPerUnit: 18, rateDate: "2026-09-01", ageDays: 4 });
    assert.equal((await lookup("currency=USD&date=2026-09-20")).body.rate, null, "older than the look-back window");
    assert.equal((await lookup("currency=USD&date=2026-08-30")).body.rate, null, "no rate before the date");
    assert.equal((await lookup("currency=EUR&date=2026-09-07")).body.rate, null);
    for (const query of ["currency=ZAR&date=2026-09-07", "currency=USD&date=yesterday", "currency=USD&date=2026-09-07&amount=-1", "currency=USD&date=2026-09-07&rate=1"]) {
      assert.equal((await lookup(query)).status, 400, query);
    }
  });
});

describe("a foreign-currency receipt records where its rand amount came from", () => {
  it("left out: taken from the table; typed: kept, with the table's rate beside it; no rate and nothing typed: asked for", async () => {
    const claim = await openClaim();
    const add = async (body: Record<string, unknown>) => read(await receiptsRoute.POST(await req(OWNER, "POST", body)));

    const missing = await add(dinner(claim.id));
    assert.equal(missing.status, 400);
    assert.equal(missing.body.field, "amountZar");
    assert.match(missing.body.error, /no reference rate for KES/);

    await setRates({ updatedAt: null, set: [{ currency: "KES", date: "2026-09-07", zarPerUnit: 0.1402 }] });
    const fromTable = await add(dinner(claim.id));
    assert.equal(fromTable.status, 201, fromTable.text);
    assert.equal(fromTable.body.receipt.amountZar, 168.24);
    assert.deepEqual(fromTable.body.receipt.fx, { source: "table", rate: 0.1402, rateDate: "2026-09-07", tableRate: 0.1402, tableRateDate: "2026-09-07" });
    assert.equal(fromTable.body.item.fx.source, "table", "finance's queue item says so too");

    const sameAsTable = await add(dinner(claim.id, { vendor: "Java House again", amountZar: 168.24 }));
    assert.equal(sameAsTable.body.receipt.fx.source, "table", "the prefilled amount sent back unchanged counts as the table's");

    const typed = await add(dinner(claim.id, { vendor: "Carnivore", amountZar: 175 }));
    assert.equal(typed.status, 201, typed.text);
    assert.equal(typed.body.receipt.amountZar, 175);
    assert.deepEqual(typed.body.receipt.fx, { source: "typed", rate: 0.145833, rateDate: "2026-09-08", tableRate: 0.1402, tableRateDate: "2026-09-07" });
    const audit = store.db.state.auditLog.find((entry) => entry.action === "expense:receipt:add" && entry.subjectId === typed.body.receipt.id)!;
    assert.deepEqual((audit.payload as any).fx, { source: "typed", rate: 0.145833, rateDate: "2026-09-08" });

    // Editing the amount of a table-converted receipt converts again; a ZAR receipt has no fx.
    const edited = await read(await receiptRoute.PATCH(await req(OWNER, "PATCH", { amount: 1000 }), params(fromTable.body.receipt.id)));
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.receipt.amountZar, 140.2);
    assert.equal(edited.body.receipt.fx.source, "table");
    const rand = await add({ tripId: claim.id, vendor: "Bolt", date: "2026-09-08", amount: 120, currency: "ZAR", category: "ground", vatZar: 0 });
    assert.equal(rand.status, 201, rand.text);
    assert.equal("fx" in rand.body.receipt, false);
    const toRand = await read(await receiptRoute.PATCH(await req(OWNER, "PATCH", { currency: "ZAR", amount: 150 }), params(typed.body.receipt.id)));
    assert.equal(toRand.status, 200, toRand.text);
    assert.equal("fx" in toRand.body.receipt, false, "fx goes when the receipt becomes a rand one");

    const listed = await read(await expensesRoute.GET(await req(OWNER, "GET", undefined, `http://safiri.test/api/expenses?tripId=${claim.id}`)));
    assert.equal(listed.body.receipts.find((receipt: any) => receipt.id === fromTable.body.receipt.id).fx.source, "table");
  });
});
