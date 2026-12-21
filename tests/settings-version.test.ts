/**
 * Lost-update protection on the organisation settings this area owns:
 * approval-policy, expense-rules, allowances and approval-sla. A PATCH sends
 * the updatedAt it loaded; a stale one gets 409 settings_changed with the
 * current document; a missing one is accepted with a deprecation note.
 * Real route handlers, sign-in required, in-memory data, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let loginRoute: typeof import("../app/api/auth/login/route");
type SettingsRoute = { GET: (req: Request) => Promise<Response>; PATCH: (req: Request) => Promise<Response> };
const routes: Record<string, SettingsRoute> = {};

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const ADMIN = "USR-admin-version";
let cookie = "";

/** Two different valid changes per document, so a second save really changes something. */
const CHANGES: Record<string, [Record<string, unknown>, Record<string, unknown>]> = {
  "approval-policy": [{ selfServiceCapZar: 15000 }, { selfServiceCapZar: 16000 }],
  "expense-rules": [{ rules: { "missing-receipt": { enabled: false } } }, { rules: { "missing-receipt": { enabled: true } } }],
  allowances: [{ mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: 4.5 }] }, { mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: 4.6 }] }],
  "approval-sla": [{ workingHours: 16 }, { workingHours: 8 }],
};

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Settings version tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  routes["approval-policy"] = await import("../app/api/admin/approval-policy/route");
  routes["expense-rules"] = await import("../app/api/admin/expense-rules/route");
  routes.allowances = await import("../app/api/admin/allowances/route");
  routes["approval-sla"] = await import("../app/api/admin/approval-sla/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  store.db.state.users.push({
    id: ADMIN, orgId: "ORG-stdbank", role: "admin", tier: 3, email: "admin-version@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  const secret = randomBytes(18).toString("base64url");
  store.db.state.credentials.push({ userId: ADMIN, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  const response = await loginRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin-version@example.test", password: secret }) }));
  cookie = response.headers.get("set-cookie")!.split(";")[0];
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0);
});

async function call(name: string, method: "GET" | "PATCH", body?: unknown) {
  const req = new Request(`http://safiri.test/api/admin/${name}`, {
    method, headers: { "content-type": "application/json", cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await routes[name][method](req);
  return { status: response.status, body: await response.json() as Record<string, any> };
}

describe("settings_changed", () => {
  for (const name of Object.keys(CHANGES)) {
    it(`${name}: stale updatedAt → 409 with the current document; current one → saved; missing → deprecation note`, async () => {
      const [first, second] = CHANGES[name];
      const loaded = await call(name, "GET");
      assert.equal(loaded.status, 200);
      const version = loaded.body.updatedAt ?? null;

      const saved = await call(name, "PATCH", { ...first, updatedAt: version });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.deprecation, undefined);
      assert.equal(typeof saved.body.updatedAt, "string");
      assert.notEqual(saved.body.updatedAt, version);

      const stale = await call(name, "PATCH", { ...second, updatedAt: version });
      assert.equal(stale.status, 409, JSON.stringify(stale.body));
      assert.equal(stale.body.code, "settings_changed");
      assert.equal(stale.body.current.updatedAt, saved.body.updatedAt, "the current document comes back");
      assert.equal((await call(name, "GET")).body.updatedAt, saved.body.updatedAt, "nothing changed");

      const next = await call(name, "PATCH", { ...second, updatedAt: saved.body.updatedAt });
      assert.equal(next.status, 200, JSON.stringify(next.body));
      assert.ok(next.body.updatedAt > saved.body.updatedAt, "every save gets a later updatedAt");

      const legacy = await call(name, "PATCH", first);
      assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
      assert.match(legacy.body.deprecation, /Send updatedAt/);

      assert.equal((await call(name, "PATCH", { ...first, updatedAt: 12 })).status, 400);
    });
  }
});
