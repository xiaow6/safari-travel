/**
 * Round 11 X3 hand-over: the login route honours the organisation's password
 * sign-in setting, and the public single sign-on status route. No network.
 */
import { strict as assert } from "node:assert";
import { after, before, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { User } from "../lib/db/schema";

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const SECRET = randomBytes(18).toString("base64url");

before(() => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("blocked"); };
});
after(() => {
  globalThis.fetch = originalFetch;
  for (const key of ["SAFIRI_OIDC_ISSUER", "SAFIRI_OIDC_CLIENT_ID", "SAFIRI_OIDC_CLIENT_SECRET", "SAFIRI_OIDC_ALLOWED_DOMAINS", "SAFIRI_PUBLIC_URL", "SAFIRI_AUTH_MODE"]) delete process.env[key];
  assert.equal(networkCalls, 0);
});

it("password sign-in is refused, after the password checks out, where the organisation uses single sign-on", async () => {
  const store = await import("../lib/db/store");
  const { seed } = await import("../lib/seed/seed");
  const password = await import("../lib/auth/password");
  const login = await import("../app/api/auth/login/route");
  const status = await import("../app/api/auth/oidc/route");
  process.env.SAFIRI_AUTH_MODE = "required";
  seed(42);
  store.db.bootstrapped = true;
  const users: User[] = [
    { id: "USR-a", orgId: "ORG-stdbank", role: "admin", tier: 3, email: "a@example.co.za", firstName: "A", lastName: "Admin", department: "IT", costCentreId: "CC-OPS-HR-2026" },
    { id: "USR-e", orgId: "ORG-stdbank", role: "employee", tier: 3, email: "e@example.co.za", firstName: "E", lastName: "Employee", department: "IT", costCentreId: "CC-OPS-HR-2026" },
  ];
  store.db.state.users.push(...users);
  for (const user of users) store.db.state.credentials.push({ userId: user.id, passwordHash: await password.hashPassword(SECRET), updatedAt: new Date().toISOString() });
  const attempt = (email: string, secret = SECRET) => login.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: secret }) }));

  assert.deepEqual(await (await status.GET()).json(), { enabled: false, label: null, startUrl: null });
  Object.assign(process.env, { SAFIRI_OIDC_ISSUER: "https://login.microsoftonline.com/tenant-1/v2.0", SAFIRI_OIDC_CLIENT_ID: "c", SAFIRI_OIDC_CLIENT_SECRET: "s", SAFIRI_OIDC_ALLOWED_DOMAINS: "example.co.za", SAFIRI_PUBLIC_URL: "https://safiri.example.co.za" });
  assert.deepEqual(await (await status.GET()).json(), { enabled: true, label: "Microsoft", startUrl: "/api/auth/oidc/start" });

  store.db.state.organizations.find((org) => org.id === "ORG-stdbank")!.passwordSignIn = "administrators";
  assert.equal((await attempt("a@example.co.za")).status, 200, "the administrator keeps password sign-in");
  const refused = await attempt("e@example.co.za");
  assert.equal(refused.status, 403);
  const body = await refused.json();
  assert.equal(body.code, "password_sign_in_off");
  assert.equal(body.sso.label, "Microsoft");
  assert.equal(refused.headers.get("set-cookie"), null);
  assert.equal((await attempt("e@example.co.za", "wrong-password-x")).status, 401, "a wrong password still says only that");
  store.db.state.organizations.find((org) => org.id === "ORG-stdbank")!.passwordSignIn = "off";
  assert.equal((await attempt("a@example.co.za")).status, 403);
});
