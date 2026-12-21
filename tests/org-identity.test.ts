/**
 * Organisation identity and base cities (round 9, O1): admin organisation
 * settings, the person's base city in user create/edit and the CSV import
 * and export, and what GET /api/auth/me tells the client. Real route
 * handlers, sign-in required, in-memory data, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let identity: typeof import("../lib/org/identity");
let loginRoute: typeof import("../app/api/auth/login/route");
let meRoute: typeof import("../app/api/auth/me/route");
let orgRoute: typeof import("../app/api/admin/organisation/route");
let usersRoute: typeof import("../app/api/admin/users/route");
let userRoute: typeof import("../app/api/admin/users/[id]/route");
let importRoute: typeof import("../app/api/admin/users/import/route");
let exportRoute: typeof import("../app/api/admin/users/export/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-identity";
const EMPLOYEE = "USR-sipho";
/** GET /api/auth/me is another parcel's route; its organisation block is handed over as a patch. */
const ME_PATCHED = readFileSync("app/api/auth/me/route.ts", "utf8").includes("organizationView");

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Identity tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  identity = await import("../lib/org/identity");
  loginRoute = await import("../app/api/auth/login/route");
  meRoute = await import("../app/api/auth/me/route");
  orgRoute = await import("../app/api/admin/organisation/route");
  usersRoute = await import("../app/api/admin/users/route");
  userRoute = await import("../app/api/admin/users/[id]/route");
  importRoute = await import("../app/api/admin/users/import/route");
  exportRoute = await import("../app/api/admin/users/export/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  store.db.state.users.push({
    id: ADMIN, orgId: ORG, role: "admin", tier: 3, email: "admin-identity@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  for (const userId of [ADMIN, EMPLOYEE]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "identity tests make no network requests");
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
const org = () => store.db.state.organizations.find((candidate) => candidate.id === ORG)!;
const user = (id: string) => store.db.state.users.find((candidate) => candidate.id === id)!;

describe("organisation settings", () => {
  it("the administrator reads and changes name, short name, home country and default base city; audited; stale saves refused", async () => {
    const loaded = await read(await orgRoute.GET(await req(ADMIN, "GET")));
    assert.equal(loaded.status, 200, loaded.text);
    assert.equal(loaded.body.organization.name, org().name);
    assert.equal(loaded.body.organization.shortName, null);
    assert.equal(loaded.body.organization.displayShortName, org().name, "without a short name the name is shown");
    assert.equal(loaded.body.organization.updatedAt, null);

    const saved = await read(await orgRoute.PATCH(await req(ADMIN, "PATCH", {
      updatedAt: null, name: "  Kopano   Logistics ", shortName: "Kopano", country: "ZA", defaultBaseCity: "joburg",
    })));
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.changed.sort(), ["defaultBaseCity", "name", "shortName"]);
    const view = saved.body.organization;
    assert.equal(view.name, "Kopano Logistics");
    assert.equal(view.shortName, "Kopano");
    assert.equal(view.displayShortName, "Kopano");
    assert.equal(view.countryName, "South Africa");
    assert.equal(view.defaultBaseCity, "JNB");
    assert.equal(view.defaultBaseCityName, "Johannesburg");
    assert.equal(typeof view.updatedAt, "string");
    assert.equal(view.updatedBy, ADMIN);
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "admin:organisation:update");
    assert.equal(audit.length, 1);
    assert.deepEqual((audit[0].payload as any).changes.defaultBaseCity, { from: null, to: "JNB" });

    // Someone else's save in between: refused with the current document, nothing changes.
    const stale = await read(await orgRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: null, shortName: "KL" })));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "settings_changed");
    assert.equal(stale.body.current.shortName, "Kopano");
    assert.equal(org().shortName, "Kopano");

    // Clearing.
    const cleared = await read(await orgRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: view.updatedAt, shortName: null, defaultBaseCity: "" })));
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.body.organization.shortName, null);
    assert.equal(cleared.body.organization.defaultBaseCity, null);
    assert.equal("shortName" in org(), false);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("validates every field and refuses everyone but administrators", async () => {
    for (const [body, field] of [
      [{ name: "" }, "name"],
      [{ name: "x".repeat(121) }, "name"],
      [{ name: "Line\nbreak" }, "name"],
      [{ shortName: "x".repeat(25) }, "shortName"],
      [{ country: "US" }, "country"],
      [{ defaultBaseCity: "Atlantis" }, "defaultBaseCity"],
      [{ defaultBaseCity: 7 }, "defaultBaseCity"],
      [{ colour: "blue" }, "colour"],
    ] as const) {
      const result = await read(await orgRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: null, ...body })));
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.body.field, field, JSON.stringify(body));
    }
    assert.equal((await read(await orgRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: null })))).status, 400, "nothing to change");
    assert.equal((await read(await orgRoute.GET(await req(EMPLOYEE, "GET")))).status, 403);
    assert.equal((await read(await orgRoute.PATCH(await req(EMPLOYEE, "PATCH", { updatedAt: null, name: "Mine" })))).status, 403);
    assert.equal(store.db.state.auditLog.some((entry) => entry.action === "admin:organisation:update"), false);
  });
});

describe("base city per person", () => {
  it("is set on create and edit (code or city name), cleared with null, and falls back to the organisation's default", async () => {
    const created = await read(await usersRoute.POST(await req(ADMIN, "POST", {
      email: "new.traveller@sb.co.za", firstName: "Ayanda", lastName: "Mokoena", role: "employee",
      department: "Operations", costCentreId: "CC-OPS-HR-2026", baseCity: "Cape Town",
    })));
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.user.baseCity, "CPT");
    assert.equal(created.body.user.baseCityName, "Cape Town");
    assert.equal(created.body.user.effectiveBaseCitySource, "person");
    const id = created.body.user.id as string;
    assert.equal((store.db.state.auditLog.find((entry) => entry.action === "admin:user:create" && entry.subjectId === id)!.payload as any).baseCity, "CPT");

    const bad = await read(await userRoute.PATCH(await req(ADMIN, "PATCH", { baseCity: "XXX" }), params(id)));
    assert.equal(bad.status, 400);
    assert.equal(bad.body.field, "baseCity");

    const moved = await read(await userRoute.PATCH(await req(ADMIN, "PATCH", { baseCity: "dur" }), params(id)));
    assert.equal(moved.status, 200, moved.text);
    assert.deepEqual(moved.body.changed, ["baseCity"]);
    assert.equal(user(id).baseCity, "DUR");

    org().defaultBaseCity = "JNB";
    const cleared = await read(await userRoute.PATCH(await req(ADMIN, "PATCH", { baseCity: null }), params(id)));
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal("baseCity" in user(id), false);
    assert.equal(cleared.body.user.baseCity, null);
    assert.equal(cleared.body.user.effectiveBaseCity, "JNB");
    assert.equal(cleared.body.user.effectiveBaseCitySource, "organisation");
    assert.deepEqual(identity.baseCityFor(user(id)), { code: "JNB", name: "Johannesburg", source: "organisation" });
    delete org().defaultBaseCity;
    assert.deepEqual(identity.baseCityFor(user(id)), { code: null, name: null, source: null });

    const listed = await read(await usersRoute.GET(await req(ADMIN, "GET", undefined, "http://safiri.test/api/admin/users?q=ayanda")));
    assert.equal(listed.body.users[0].baseCity, null);
    assert.ok("effectiveBaseCity" in listed.body.users[0]);
  });

  it("goes through the CSV import (dry run shows it) and export; a file without the column leaves it as it is", async () => {
    const sipho = user(EMPLOYEE);
    const manager = sipho.managerId ? user(sipho.managerId).email : "";
    const row = (city: string) => `${sipho.email},${sipho.firstName},${sipho.lastName},${sipho.role},${sipho.department},${sipho.costCentreId},${manager},${city}`;
    const upload = async (text: string, mode: string) => read(await importRoute.POST(new Request(`http://safiri.test/api/admin/users/import?mode=${mode}`, {
      method: "POST", headers: { "content-type": "text/csv", cookie: await as(ADMIN) }, body: text,
    })));
    const header = "email,first name,last name,role,department,cost centre,manager email,base city";

    const dry = await upload(`${header}\n${row("Johannesburg")}\nnew.one@sb.co.za,New,One,employee,Ops,${sipho.costCentreId},,Atlantis\n`, "dry-run");
    assert.equal(dry.status, 200, dry.text);
    const [update, invalid] = dry.body.rows;
    assert.equal(update.action, "update");
    assert.deepEqual(update.changes, { baseCity: { from: null, to: "JNB" } });
    assert.equal(invalid.action, "error");
    assert.deepEqual(invalid.errors.map((problem: any) => problem.field), ["baseCity"]);
    assert.equal(user(EMPLOYEE).baseCity, undefined, "a dry run changes nothing");

    const applied = await upload(`${header}\n${row("JNB")}\n`, "apply");
    assert.equal(applied.status, 200, applied.text);
    assert.equal(user(EMPLOYEE).baseCity, "JNB");

    const exported = await exportRoute.GET(await req(ADMIN, "GET", undefined, "http://safiri.test/api/admin/users/export"));
    const lines = (await exported.text()).split("\r\n");
    assert.equal(lines[0], header);
    assert.ok(lines.some((line) => line.startsWith(`${sipho.email},`) && line.endsWith(",JNB")), "the export carries the base city");

    // An older file without the column: base city unchanged.
    const legacy = await upload(`email,first name,last name,role,department,cost centre,manager email\n${row("").replace(/,$/, "")}\n`, "apply");
    assert.equal(legacy.status, 200, legacy.text);
    assert.equal(legacy.body.rows[0].action, "unchanged");
    assert.equal(user(EMPLOYEE).baseCity, "JNB");

    // An empty cell clears it.
    await upload(`${header}\n${row("")}\n`, "apply");
    assert.equal(user(EMPLOYEE).baseCity, undefined);
  });
});

describe("what the client loads for the current user", () => {
  it("GET /api/auth/me names the organisation and the person's base city", { skip: !ME_PATCHED && "the /api/auth/me patch (org-admin-round9-me.patch) is not applied" }, async () => {
    org().shortName = "Std Bank";
    user(EMPLOYEE).baseCity = "CPT";
    const me = await read(await meRoute.GET(await req(EMPLOYEE, "GET")));
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.organization.id, ORG);
    assert.equal(me.body.organization.name, org().name);
    assert.equal(me.body.organization.displayShortName, "Std Bank");
    assert.equal(me.body.user.baseCity, "CPT", "the stored field: the IATA code");
    assert.equal(me.body.user.baseCityName, "Cape Town");
    assert.equal(me.body.user.effectiveBaseCity, "CPT");
    assert.equal(me.body.user.effectiveBaseCitySource, "person");
    assert.doesNotMatch(me.text, /sfe1\.|legalSurname|legalGivenNames|passportEnc|"number"/, "no protected profile values");
  });
});
