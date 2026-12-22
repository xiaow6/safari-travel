/**
 * Single sign-on by OpenID Connect (round 11, X3) against an in-process fake
 * issuer: its own RSA key, discovery document, key set and token endpoint.
 * The real fetch is blocked and counted; nothing leaves the process.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import type { User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let oidc: typeof import("../lib/auth/oidc");
let session: typeof import("../lib/auth/session");
let password: typeof import("../lib/auth/password");
let signInRoute: typeof import("../app/api/admin/sign-in/route");
let loginRoute: typeof import("../app/api/auth/login/route");
const originalFetch = globalThis.fetch;
let networkCalls = 0;

const ISSUER = "https://idp.fake.test/tenant-1/v2.0";
const CLIENT = "safiri-client";
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-sso";
const PERSON = "USR-person-sso";
const ADMIN_PASSWORD = randomBytes(18).toString("base64url");
const PERSON_PASSWORD = randomBytes(18).toString("base64url");

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "k1", use: "sig", alg: "RS256" };

/** What the fake issuer puts in the next ID token (merged over the defaults). */
let claimsFor: (nonce: string) => Record<string, unknown>;
let signWith: KeyObject = privateKey;
let alg = "RS256";
let tokenStatus = 200;
const issued = new Map<string, string>(); // code → nonce
const requests: string[] = [];

function sign(claims: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg, kid: "k1", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  if (alg === "none") return `${head}.${body}.`;
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(signWith).toString("base64url")}`;
}

const fakeIssuer: import("../lib/auth/oidc").OidcFetch = async (url, init) => {
  requests.push(url);
  const reply = (status: number, body: unknown) => ({ status, json: async () => body });
  if (url === `${ISSUER}/.well-known/openid-configuration`) {
    return reply(200, { issuer: ISSUER, authorization_endpoint: "https://idp.fake.test/authorize", token_endpoint: "https://idp.fake.test/token", jwks_uri: "https://idp.fake.test/keys" });
  }
  if (url === "https://idp.fake.test/keys") return reply(200, { keys: [jwk] });
  if (url === "https://idp.fake.test/token") {
    const form = new URLSearchParams(init?.body ?? "");
    assert.equal(form.get("client_secret"), "s3cret", "client secret sent to the token endpoint only");
    assert.equal(form.get("redirect_uri"), "https://safiri.example.co.za/api/auth/oidc/callback");
    assert.ok(form.get("code_verifier"), "PKCE verifier");
    const nonce = issued.get(form.get("code") ?? "");
    if (!nonce || tokenStatus !== 200) return reply(400, { error: "invalid_grant" });
    issued.delete(form.get("code")!);
    const now = Math.floor(Date.now() / 1000);
    return reply(200, { id_token: sign({ iss: ISSUER, aud: CLIENT, sub: "sub-1", iat: now, exp: now + 600, nonce, ...claimsFor(nonce) }), access_token: "x" });
  }
  return reply(404, {});
};

function configure() {
  Object.assign(process.env, {
    SAFIRI_OIDC_ISSUER: ISSUER, SAFIRI_OIDC_CLIENT_ID: CLIENT, SAFIRI_OIDC_CLIENT_SECRET: "s3cret",
    SAFIRI_OIDC_ALLOWED_DOMAINS: "example.co.za", SAFIRI_PUBLIC_URL: "https://safiri.example.co.za",
  });
  delete process.env.SAFIRI_OIDC_REDIRECT_URI;
  delete process.env.SAFIRI_OIDC_LABEL;
}
function unconfigure() {
  for (const key of ["SAFIRI_OIDC_ISSUER", "SAFIRI_OIDC_CLIENT_ID", "SAFIRI_OIDC_CLIENT_SECRET", "SAFIRI_OIDC_ALLOWED_DOMAINS", "SAFIRI_PUBLIC_URL", "SAFIRI_OIDC_REDIRECT_URI", "SAFIRI_OIDC_LABEL"]) delete process.env[key];
}

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("network blocked in the OIDC tests"); };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  oidc = await import("../lib/auth/oidc");
  session = await import("../lib/auth/session");
  password = await import("../lib/auth/password");
  signInRoute = await import("../app/api/admin/sign-in/route");
  loginRoute = await import("../app/api/auth/login/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  configure();
  oidc.setOidcFetch(fakeIssuer);
  oidc.resetPendingSignIns();
  (await import("../lib/auth/rate-limit")).resetLoginLimiter();
  signWith = privateKey;
  alg = "RS256";
  tokenStatus = 200;
  requests.length = 0;
  claimsFor = () => ({ email: "Thandi.Nkosi@example.co.za", email_verified: true });
  seed(42);
  store.db.bootstrapped = true;
  const state = store.db.state;
  const person = (id: string, role: User["role"], email: string): User => ({ id, orgId: ORG, role, tier: 3, email, firstName: id === ADMIN ? "Ayanda" : "Thandi", lastName: "Test", department: "Operations", costCentreId: "CC-OPS-HR-2026" });
  state.users.push(person(ADMIN, "admin", "ayanda.admin@example.co.za"), person(PERSON, "employee", "thandi.nkosi@example.co.za"));
  state.credentials.push({ userId: ADMIN, passwordHash: await password.hashPassword(ADMIN_PASSWORD), updatedAt: new Date().toISOString() });
  state.credentials.push({ userId: PERSON, passwordHash: await password.hashPassword(PERSON_PASSWORD), updatedAt: new Date().toISOString() });
});

after(() => {
  oidc.setOidcFetch(null);
  globalThis.fetch = originalFetch;
  unconfigure();
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "no network requests");
});

/** Start → (provider authenticates) → callback, as a browser would; returns the final response. */
async function signIn(options: { next?: string; tamperState?: boolean; noCookie?: boolean; reuse?: boolean } = {}) {
  const start = await oidc.handleStart(new Request(`https://safiri.example.co.za/api/auth/oidc/start${options.next ? `?next=${encodeURIComponent(options.next)}` : ""}`));
  assert.equal(start.status, 303);
  const location = new URL(start.headers.get("location")!);
  const cookie = start.headers.get("set-cookie")!.split(";")[0];
  const state = location.searchParams.get("state")!;
  const code = randomBytes(12).toString("base64url");
  issued.set(code, location.searchParams.get("nonce")!);
  const callback = (s: string) => new Request(`https://safiri.example.co.za/api/auth/oidc/callback?code=${code}&state=${s}`, { headers: options.noCookie ? {} : { cookie } });
  const response = await oidc.handleCallback(callback(options.tamperState ? `${state}x` : state));
  if (options.reuse) return { response, again: await oidc.handleCallback(callback(state)), location };
  return { response, location };
}
const errorOf = (response: Response) => new URL(response.headers.get("location")!, "https://x.test").searchParams.get("signin_error");
const sessionUser = (response: Response) => {
  const cookie = (response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""]).find((c) => c.startsWith(`${session.SESSION_COOKIE}=`));
  return cookie ? session.userForToken(cookie.split(";")[0].split("=")[1]) : undefined;
};

describe("configuration by environment variables", () => {
  it("is off without variables, refuses partial or unsafe settings, and never shows the secret", () => {
    unconfigure();
    assert.deepEqual(oidc.ssoStatus(), { enabled: false, configured: false });
    process.env.SAFIRI_OIDC_ISSUER = ISSUER;
    const partial = oidc.ssoStatus();
    assert.ok(!partial.enabled && partial.configured && /SAFIRI_OIDC_CLIENT_ID/.test(partial.problem));
    configure();
    process.env.SAFIRI_OIDC_ISSUER = "https://login.microsoftonline.com/common/v2.0";
    assert.match((oidc.ssoStatus() as { problem: string }).problem, /tenant-specific/);
    process.env.SAFIRI_OIDC_ISSUER = "http://idp.fake.test";
    assert.match((oidc.ssoStatus() as { problem: string }).problem, /https/);
    configure();
    delete process.env.SAFIRI_PUBLIC_URL;
    assert.match((oidc.ssoStatus() as { problem: string }).problem, /SAFIRI_PUBLIC_URL/);
    configure();
    process.env.SAFIRI_OIDC_ISSUER = "https://accounts.google.com";
    const google = oidc.ssoStatus();
    assert.ok(google.enabled && google.config.provider === "google" && google.config.label === "Google");
    process.env.SAFIRI_OIDC_ISSUER = "https://login.microsoftonline.com/0b1c-tenant/v2.0";
    const entra = oidc.ssoStatus();
    assert.ok(entra.enabled && entra.config.provider === "microsoft" && entra.config.label === "Microsoft");
    configure();
    assert.ok(!JSON.stringify(oidc.ssoPublicView()).includes("s3cret"));
  });
});

describe("sign-in through the provider", () => {
  it("signs in the existing person with the verified e-mail and goes to the page asked for", async () => {
    const { response, location } = await signIn({ next: "/approvals" });
    assert.equal(location.origin + location.pathname, "https://idp.fake.test/authorize");
    for (const [key, value] of [["client_id", CLIENT], ["response_type", "code"], ["scope", "openid email profile"], ["code_challenge_method", "S256"], ["redirect_uri", "https://safiri.example.co.za/api/auth/oidc/callback"]]) assert.equal(location.searchParams.get(key), value);
    assert.ok(!location.search.includes("s3cret"));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/approvals");
    assert.equal(sessionUser(response)?.id, PERSON);
    const login = store.db.state.auditLog.at(-1)!;
    assert.equal(login.action, "auth:login");
    assert.deepEqual(login.payload, { method: "oidc", issuer: ISSUER });
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("never creates an account: an unknown or deactivated e-mail is refused", async () => {
    const users = store.db.state.users.length;
    claimsFor = () => ({ email: "new.person@example.co.za", email_verified: true });
    const unknown = (await signIn()).response;
    assert.equal(errorOf(unknown), "no_account");
    assert.equal(store.db.state.users.length, users);
    assert.equal(sessionUser(unknown), undefined);
    store.db.state.users.find((u) => u.id === PERSON)!.deactivatedAt = new Date().toISOString();
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: true });
    assert.equal(errorOf((await signIn()).response), "no_account");
    assert.equal(store.db.state.auditLog.at(-1)!.action, "auth:oidc:refused");
  });

  it("takes the e-mail only when the provider vouches for it, in an allowed domain", async () => {
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: false });
    assert.equal(errorOf((await signIn()).response), "email_not_verified");
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za" });
    assert.equal(errorOf((await signIn()).response), "email_not_verified");
    // A person whose Safiri e-mail is outside the allowed domains cannot sign in this way.
    store.db.state.users.find((u) => u.id === PERSON)!.email = "thandi@elsewhere.test";
    claimsFor = () => ({ email: "thandi@elsewhere.test", email_verified: true });
    assert.equal(errorOf((await signIn()).response), "domain_not_allowed");
    // Microsoft Entra: email_verified is absent; xms_edov (domain owner verified) counts.
    store.db.state.users.find((u) => u.id === PERSON)!.email = "thandi.nkosi@example.co.za";
    const config = oidc.ssoStatus();
    assert.ok(config.enabled);
    assert.deepEqual(oidc.verifiedEmail({ ...config.config, provider: "microsoft" }, { email: "Thandi.Nkosi@example.co.za", xms_edov: true }), { email: "thandi.nkosi@example.co.za" });
    assert.deepEqual(oidc.verifiedEmail({ ...config.config, provider: "microsoft" }, { email: "thandi.nkosi@example.co.za" }), { error: "email_not_verified" });
    assert.deepEqual(oidc.verifiedEmail({ ...config.config, provider: "google" }, { email: "thandi.nkosi@example.co.za", email_verified: true, hd: "gmail.com" }), { error: "domain_not_allowed" });
  });

  it("refuses tokens that are forged, for another application, expired, unsigned or replayed", async () => {
    signWith = other.privateKey;
    assert.equal(errorOf((await signIn()).response), "invalid_token");
    signWith = privateKey;
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: true, aud: "someone-else" });
    assert.equal(errorOf((await signIn()).response), "invalid_token");
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: true, iss: "https://evil.test" });
    assert.equal(errorOf((await signIn()).response), "invalid_token");
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: true, exp: Math.floor(Date.now() / 1000) - 3600 });
    assert.equal(errorOf((await signIn()).response), "invalid_token");
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: true, nonce: "not-this-sign-in" });
    assert.equal(errorOf((await signIn()).response), "invalid_token");
    claimsFor = () => ({ email: "thandi.nkosi@example.co.za", email_verified: true });
    alg = "none";
    assert.equal(errorOf((await signIn()).response), "invalid_token");
    alg = "RS256";
    tokenStatus = 400;
    assert.equal(errorOf((await signIn()).response), "provider_refused");
  });

  it("the callback must come back to the browser that started it, once, with a matching state", async () => {
    assert.equal(errorOf((await signIn({ tamperState: true })).response), "expired");
    assert.equal(errorOf((await signIn({ noCookie: true })).response), "expired");
    const { response, again } = (await signIn({ reuse: true })) as { response: Response; again: Response };
    assert.equal(sessionUser(response)?.id, PERSON);
    assert.equal(errorOf(again), "expired");
    const cancelled = await oidc.handleCallback(new Request("https://safiri.example.co.za/api/auth/oidc/callback?error=access_denied&state=x"));
    assert.equal(errorOf(cancelled), "cancelled");
  });

  it("goes back only to a page of this site", async () => {
    for (const next of ["https://evil.test/", "//evil.test/x", "/\\evil.test", "javascript:alert(1)"]) assert.equal(oidc.safeNext(next), "/");
    assert.equal(oidc.safeNext("/trips/TRP-1"), "/trips/TRP-1");
    assert.equal((await signIn({ next: "//evil.test" })).response.headers.get("location"), "/");
  });

  it("is off under demonstration sign-in and without configuration", async () => {
    process.env.SAFIRI_AUTH_MODE = "demo";
    assert.equal(errorOf(await oidc.handleStart(new Request("https://safiri.example.co.za/api/auth/oidc/start"))), "sso_off");
    process.env.SAFIRI_AUTH_MODE = "required";
    unconfigure();
    assert.equal(errorOf(await oidc.handleStart(new Request("https://safiri.example.co.za/api/auth/oidc/start"))), "sso_off");
    assert.equal(requests.length, 0);
  });
});

describe("password sign-in per organisation", () => {
  const cookieFor = async (email: string, secret: string) => {
    const response = await loginRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: secret }) }));
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie")!.split(";")[0];
  };
  const patch = async (cookie: string, body: unknown) => {
    const response = await signInRoute.PATCH(new Request("http://safiri.test/api", { method: "PATCH", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };

  it("an administrator restricts it to administrators or turns it off; it stays on when single sign-on is not set up", async () => {
    const admin = await cookieFor("ayanda.admin@example.co.za", ADMIN_PASSWORD);
    const view = await signInRoute.GET(new Request("http://safiri.test/api", { headers: { cookie: admin } }));
    const settings = (await view.json()).settings;
    assert.equal(settings.passwordSignIn, "allowed");
    assert.equal(settings.sso.enabled, true);
    assert.deepEqual(settings.sso.allowedDomains, ["example.co.za"]);
    assert.ok(!JSON.stringify(settings).includes("s3cret"));
    const person = store.db.state.users.find((u) => u.id === PERSON)!;
    const adminUser = store.db.state.users.find((u) => u.id === ADMIN)!;

    const restricted = await patch(admin, { passwordSignIn: "administrators", updatedAt: settings.updatedAt });
    assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
    assert.deepEqual(restricted.body.changed, ["passwordSignIn"]);
    assert.equal(oidc.passwordSignInAllowed(person), false);
    assert.equal(oidc.passwordSignInAllowed(adminUser), true, "the administrator keeps a way in");
    assert.equal((await patch(admin, { passwordSignIn: "off", updatedAt: "2000-01-01T00:00:00.000Z" })).body.code, "settings_changed");
    assert.equal((await patch(admin, { passwordSignIn: "off" })).status, 200);
    assert.equal(oidc.passwordSignInAllowed(adminUser), false);
    assert.equal(store.db.state.auditLog.filter((e) => e.action === "admin:sign-in:update").length, 2);

    // A broken or missing provider must not lock everyone out.
    unconfigure();
    assert.equal(oidc.passwordSignInAllowed(person), true);
    configure();
    assert.equal((await patch(admin, { passwordSignIn: "allowed" })).status, 200);
    unconfigure();
    const refused = await patch(admin, { passwordSignIn: "off" });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "sso_not_configured");
    assert.equal((await patch(admin, { passwordSignIn: "sometimes" })).status, 400);
    assert.equal((await patch(admin, { other: 1 })).status, 400);
    const employee = await cookieFor("thandi.nkosi@example.co.za", PERSON_PASSWORD);
    assert.equal((await signInRoute.GET(new Request("http://safiri.test/api", { headers: { cookie: employee } }))).status, 403);
  });
});
