/**
 * Organisation administration: people, setup links and approval routing.
 * Exercises real route handlers against an in-memory store with network and
 * model access blocked. Passwords are random per run.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let setupToken: typeof import("../lib/auth/setup-token");
let loginRoute: typeof import("../app/api/auth/login/route");
let meRoute: typeof import("../app/api/auth/me/route");
let setPasswordRoute: typeof import("../app/api/auth/set-password/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let tripsRoute: typeof import("../app/api/trips/route");
let usersRoute: typeof import("../app/api/admin/users/route");
let userRoute: typeof import("../app/api/admin/users/[id]/route");
let deactivateRoute: typeof import("../app/api/admin/users/[id]/deactivate/route");
let reactivateRoute: typeof import("../app/api/admin/users/[id]/reactivate/route");
let inviteRoute: typeof import("../app/api/admin/users/[id]/invite/route");
let policyRoute: typeof import("../app/api/admin/approval-policy/route");
let reassignRoute: typeof import("../app/api/admin/trips/[id]/reassign/route");
let tripRoute: typeof import("../app/api/trips/[id]/route");
let clarifyRoute: typeof import("../app/api/trips/[id]/clarify/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
let temporaryDirectory: string;
const seenBodies: string[] = [];
/** Every setup token issued in this run; none may appear in the audit log. */
const issuedTokens: string[] = [];
const passwords = new Map<string, string>();

const ORG = "ORG-stdbank";
const OTHER_ORG = "ORG-other";
const ADMIN = "USR-admin-test";
const OTHER_ADMIN = "USR-other-admin";
const OTHER_USER = "USR-other-user";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  temporaryDirectory = await mkdtemp(join(tmpdir(), "safiri-admin-test-"));
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Admin tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  setupToken = await import("../lib/auth/setup-token");
  loginRoute = await import("../app/api/auth/login/route");
  meRoute = await import("../app/api/auth/me/route");
  setPasswordRoute = await import("../app/api/auth/set-password/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  tripsRoute = await import("../app/api/trips/route");
  usersRoute = await import("../app/api/admin/users/route");
  userRoute = await import("../app/api/admin/users/[id]/route");
  deactivateRoute = await import("../app/api/admin/users/[id]/deactivate/route");
  reactivateRoute = await import("../app/api/admin/users/[id]/reactivate/route");
  inviteRoute = await import("../app/api/admin/users/[id]/invite/route");
  policyRoute = await import("../app/api/admin/approval-policy/route");
  reassignRoute = await import("../app/api/admin/trips/[id]/reassign/route");
  tripRoute = await import("../app/api/trips/[id]/route");
  clarifyRoute = await import("../app/api/trips/[id]/clarify/route");
});

function person(id: string, orgId: string, role: User["role"], extra: Partial<User> = {}): User {
  return {
    id, orgId, role, tier: 3, email: `${id.toLowerCase()}@example.test`, firstName: "Test", lastName: id,
    department: "Operations", costCentreId: orgId === ORG ? "CC-OPS-HR-2026" : "CC-OTHER", ...extra,
  };
}

async function giveCredential(userId: string) {
  const secret = randomBytes(18).toString("base64url");
  passwords.set(userId, secret);
  store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
}

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  const state = store.db.state;
  state.users.push(person(ADMIN, ORG, "admin", { firstName: "Ayanda", lastName: "Admin" }));
  // A second tenant: its people must be invisible and untouchable.
  state.organizations.push({ id: OTHER_ORG, name: "Other Co", country: "KE" });
  state.costCentres.push({ id: "CC-OTHER", orgId: OTHER_ORG, legalEntityId: "LE-other", code: "OTHER", ownerId: OTHER_ADMIN, budgetZarFy: 1, spentZarFy: 0, fiscalYear: 2026 });
  state.users.push(person(OTHER_ADMIN, OTHER_ORG, "admin"), person(OTHER_USER, OTHER_ORG, "employee", { firstName: "Sipho" }));
  for (const userId of [ADMIN, OTHER_ADMIN, "USR-sipho", "USR-tshabalala", "USR-mandla", "USR-naledi", "USR-finance"]) {
    await giveCredential(userId);
  }
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  await rm(temporaryDirectory, { recursive: true, force: true });
  assert.equal(networkCalls, 0, "admin tests make no network requests");
  for (const body of seenBodies) assert.doesNotMatch(body, /scrypt\$|passwordHash|tokenHash/, "no credential material in any response");
});

const userOf = (id: string) => store.db.state.users.find((candidate) => candidate.id === id)!;
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const noParams = { params: Promise.resolve({}) };

function request(body?: unknown, opts: { cookie?: string; method?: string; url?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request(opts.url ?? "http://safiri.test/api", {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function read(response: Response): Promise<{ status: number; body: Record<string, any> }> {
  const text = await response.text();
  seenBodies.push(text, response.headers.get("set-cookie") ?? "");
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body };
}

async function login(userId: string, secret = passwords.get(userId)!) {
  const response = await loginRoute.POST(request({ email: userOf(userId).email, password: secret }));
  const setCookie = response.headers.get("set-cookie");
  const result = await read(response);
  return { ...result, cookie: setCookie?.split(";")[0] };
}

async function cookieFor(userId: string): Promise<string> {
  const result = await login(userId);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.cookie!;
}

async function startScenario(id: string, cookie?: string) {
  const fixture = scenarios.find((scenario) => scenario.id === id)!;
  return read(await startRoute.POST(request({
    prompt: fixture.seedPrompt,
    actorId: fixture.seedActorId,
    pipeline: fixture.pipeline,
    tripSeed: structuredClone(fixture.seedTrip),
  }, { cookie })));
}

const advance = async (tripId: string, body: Record<string, unknown>, cookie?: string) =>
  read(await advanceRoute.POST(request(body, { cookie }), params(tripId)));

// Small wrappers around each admin route.
const api = {
  list: async (query: string, cookie?: string) => read(await usersRoute.GET(request(undefined, { cookie, url: `http://safiri.test/api/admin/users${query}` }))),
  create: async (body: unknown, cookie?: string) => read(await usersRoute.POST(request(body, { cookie }))),
  get: async (id: string, cookie?: string) => read(await userRoute.GET(request(undefined, { cookie }), params(id))),
  patch: async (id: string, body: unknown, cookie?: string) => read(await userRoute.PATCH(request(body, { cookie, method: "PATCH" }), params(id))),
  deactivate: async (id: string, cookie?: string) => read(await deactivateRoute.POST(request({}, { cookie }), params(id))),
  reactivate: async (id: string, cookie?: string) => read(await reactivateRoute.POST(request({}, { cookie }), params(id))),
  invite: async (id: string, cookie?: string) => {
    const result = await read(await inviteRoute.POST(request({}, { cookie }), params(id)));
    if (result.status === 201) issuedTokens.push(tokenOf(result.body));
    return result;
  },
  policy: async (cookie?: string) => read(await policyRoute.GET(request(undefined, { cookie }))),
  setPolicy: async (body: unknown, cookie?: string) => read(await policyRoute.PATCH(request(body, { cookie, method: "PATCH" }))),
  setPassword: async (body: unknown) => read(await setPasswordRoute.POST(request(body))),
  reassign: async (tripId: string, body: unknown, cookie?: string) => read(await reassignRoute.POST(request(body, { cookie }), params(tripId))),
};

function tokenOf(inviteBody: Record<string, any>): string {
  const match = /#token=([A-Za-z0-9_-]+)$/.exec(String(inviteBody.path));
  assert.ok(match, "invite path carries the token in the fragment");
  return match[1];
}

/** Every admin route called once, for blanket access checks. */
function everyAdminCall(cookie?: string): Array<[string, () => Promise<{ status: number }>]> {
  return [
    ["list users", () => api.list("", cookie)],
    ["create user", () => api.create({ email: "new.person@example.test" }, cookie)],
    ["get user", () => api.get("USR-sipho", cookie)],
    ["patch user", () => api.patch("USR-sipho", { role: "admin" }, cookie)],
    ["deactivate", () => api.deactivate("USR-sipho", cookie)],
    ["reactivate", () => api.reactivate("USR-sipho", cookie)],
    ["invite", () => api.invite("USR-sipho", cookie)],
    ["read approval policy", () => api.policy(cookie)],
    ["change approval policy", () => api.setPolicy({ selfServiceCapZar: 1 }, cookie)],
    ["reassign approver", () => api.reassign("TRIP-x", { toUserId: "USR-naledi", reason: "cover" }, cookie)],
  ];
}

const newPassword = () => randomBytes(18).toString("base64url");

describe("approval routing comes from organisation settings", () => {
  it("the seeded settings reproduce the demo's former routes for every booking scenario", async () => {
    delete process.env.SAFIRI_AUTH_MODE;
    // The routes the pipeline used to hard-code: self = R 12,000 allowance,
    // dual = Lerato then Mandla, single = owner's manager or Lerato.
    const expected: Record<string, { kind: string; cap?: number; steps: string[] }> = {
      "01": { kind: "self", cap: 12_000, steps: ["policy-auto:Approval-01", "self-confirm:USR-sipho"] },
      "02": { kind: "dual", steps: ["approve:USR-tshabalala", "finance-approve:USR-mandla"] },
      "03": { kind: "single", steps: ["approve:USR-tshabalala"] },
      "04": { kind: "single", steps: ["approve:USR-tshabalala"] },
      "05": { kind: "single", steps: ["approve:USR-tshabalala"] },
    };
    for (const [id, route] of Object.entries(expected)) {
      const { status, body } = await startScenario(id);
      assert.equal(status, 200, JSON.stringify(body));
      const workflow = (body.trip as Trip).approvalWorkflow!;
      assert.equal(workflow.kind, route.kind, `scenario ${id}`);
      assert.equal(workflow.selfCapZar, route.cap, `scenario ${id}`);
      assert.deepEqual(workflow.steps.map((step) => `${step.key}:${step.actorId}`), route.steps, `scenario ${id}`);
    }
    const labels = (await startScenario("02")).body.trip.approvalWorkflow.steps.map((step: { roleLabel: string; actorName: string }) => `${step.roleLabel}/${step.actorName}`);
    assert.deepEqual(labels, ["Department head/Lerato Tshabalala", "CFO/Mandla Pieterse"]);
  });

  it("refuses to route when an approver cannot be resolved, instead of falling back to someone", async () => {
    const sipho = await cookieFor("USR-sipho");
    const admin = await cookieFor(ADMIN);
    const tripsBefore = store.db.state.trips.length;

    assert.equal((await api.setPolicy({ financeApproverId: null }, admin)).status, 200);
    const noFinance = await startScenario("02", sipho);
    assert.equal(noFinance.status, 409);
    assert.equal(noFinance.body.code, "approval_routing_unresolved");
    assert.match(noFinance.body.error, /no finance approver is configured/);

    // Mandla has no manager; without a configured approver for that case the trip is refused.
    assert.equal((await api.setPolicy({ noManagerApproverId: null }, admin)).status, 200);
    const noManager = await startScenario("04", await cookieFor("USR-naledi"));
    assert.equal(noManager.status, 409);
    assert.match(noManager.body.error, /approver for travellers without a manager/);

    // A deactivated manager is not silently replaced.
    assert.equal((await api.deactivate("USR-tshabalala", admin)).status, 200);
    const managerGone = await startScenario("03", sipho);
    assert.equal(managerGone.status, 409);
    assert.match(managerGone.body.error, /manager of USR-sipho.*deactivated/);

    assert.equal(store.db.state.trips.length, tripsBefore, "no trip is created without a route");
  });

  it("new trips use changed settings while trips already in approval keep their approvers", async () => {
    const admin = await cookieFor(ADMIN);
    const sipho = await cookieFor("USR-sipho");
    const inFlight = (await startScenario("02", sipho)).body.trip as Trip;
    assert.equal(inFlight.stage, "approve");

    const changed = await api.setPolicy({ departmentHeadId: "USR-naledi", financeApproverId: "USR-finance", selfServiceCapZar: 1_000 }, admin);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(changed.body.changed.sort(), ["departmentHeadId", "financeApproverId", "selfServiceCapZar"]);

    const fresh = (await startScenario("02", sipho)).body.trip as Trip;
    assert.deepEqual(fresh.approvalWorkflow!.steps.map((step) => step.actorId), ["USR-naledi", "USR-finance"]);
    assert.deepEqual(inFlight.approvalWorkflow!.steps.map((step) => step.actorId), ["USR-tshabalala", "USR-mandla"]);

    // The old route still decides the old trip; the new head cannot.
    const naledi = await cookieFor("USR-naledi");
    assert.equal((await advance(inFlight.id, { opKey: "approve" }, naledi)).status, 404, "not an approver of the earlier trip");
    assert.equal((await advance(inFlight.id, { opKey: "approve" }, await cookieFor("USR-tshabalala"))).status, 200);
    const done = await advance(inFlight.id, { opKey: "finance-approve" }, await cookieFor("USR-mandla"));
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((done.body.trip as Trip).stage, "done", "delivered and closed by itself");

    // The new trip goes to the new people.
    assert.equal((await advance(fresh.id, { opKey: "approve" }, naledi)).status, 200);
    assert.equal((await advance(fresh.id, { opKey: "finance-approve" }, await cookieFor("USR-finance"))).status, 200);

    // A lower allowance applies to new self-service trips: R 1,840 now needs the manager.
    const self = (await startScenario("01", sipho)).body.trip as Trip;
    assert.equal(self.approvalWorkflow!.kind, "single");
    assert.deepEqual(self.approvalWorkflow!.steps.map((step) => step.actorId), ["USR-tshabalala"]);
    const escalated = store.db.state.auditLog.findLast((entry) => entry.subjectId === self.id && entry.action === "approval:self-service:escalated");
    assert.equal(escalated?.payload.selfCapZar, 1_000);
  });

  it("configured triggers turn a single approval into two decisions, with per-department heads", async () => {
    const admin = await cookieFor(ADMIN);
    const sipho = await cookieFor("USR-sipho");
    const changed = await api.setPolicy({ dualApproval: { minTotalZar: 1_000 }, departmentHeads: { "Risk & Compliance": "USR-naledi" } }, admin);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const trip = (await startScenario("03", sipho)).body.trip as Trip;
    assert.equal(trip.approvalWorkflow!.kind, "dual");
    assert.deepEqual(trip.approvalWorkflow!.steps.map((step) => step.actorId), ["USR-naledi", "USR-mandla"]);
    assert.equal((await api.setPolicy({ dualApproval: { minTotalZar: null } }, admin)).status, 200);
    assert.equal(((await startScenario("03", sipho)).body.trip as Trip).approvalWorkflow!.kind, "single");
  });

  it("validates approval settings strictly and records changes in the audit log", async () => {
    const admin = await cookieFor(ADMIN);
    const current = await api.policy(admin);
    assert.equal(current.status, 200);
    assert.deepEqual(current.body.policy, {
      noManagerApproverId: "USR-tshabalala", departmentHeadId: "USR-tshabalala", departmentHeads: {},
      financeApproverId: "USR-mandla", selfServiceCapZar: 12_000, dualApproval: { minTotalZar: null, minTravellers: null },
    });
    await api.deactivate("USR-naledi", admin);
    const bad: Array<[unknown, RegExp]> = [
      [{}, /Nothing to change/],
      [{ approvers: [] }, /Unknown field: approvers/],
      [{ departmentHeadId: "USR-nobody" }, /not a user of this organisation/],
      [{ departmentHeadId: OTHER_USER }, /not a user of this organisation/],
      [{ financeApproverId: "USR-naledi" }, /deactivated/],
      [{ financeApproverId: 7 }, /must be a user id or null/],
      [{ departmentHeads: { Operations: OTHER_ADMIN } }, /not a user of this organisation/],
      [{ departmentHeads: ["USR-mandla"] }, /must be an object/],
      [{ selfServiceCapZar: -1 }, /selfServiceCapZar/],
      [{ selfServiceCapZar: "12000" }, /selfServiceCapZar/],
      [{ dualApproval: { minTravellers: 1 } }, /minTravellers/],
      [{ dualApproval: { minTotalZar: 0 } }, /minTotalZar/],
      [{ dualApproval: { always: true } }, /Unknown field: dualApproval.always/],
      ["not json", /must be JSON/],
    ];
    for (const [body, message] of bad) {
      const result = await api.setPolicy(body, admin);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.match(result.body.error, message);
    }
    assert.equal((await api.setPolicy({ selfServiceCapZar: 15_000 }, admin)).status, 200);
    const entry = store.db.state.auditLog.at(-1)!;
    assert.equal(entry.action, "admin:approval-policy:update");
    assert.equal(entry.actorId, ADMIN);
    assert.deepEqual(entry.payload, { changes: { selfServiceCapZar: { from: 12_000, to: 15_000 } } });
  });

  it("an older demo data file without approval settings or setup links is backfilled once, with an audit entry", async () => {
    const file = join(temporaryDirectory, "old.json");
    const snapshot = JSON.parse(JSON.stringify(store.db.state)) as Record<string, any>;
    delete snapshot.passwordSetupTokens;
    delete snapshot.organizations[0].approvalPolicy;
    await writeFile(file, JSON.stringify(snapshot));
    store.db.loadSync(file);
    try {
      assert.deepEqual(store.db.state.passwordSetupTokens, []);
      const trip = (await startScenario("02", await cookieFor("USR-sipho"))).body.trip as Trip;
      assert.deepEqual(trip.approvalWorkflow!.steps.map((step) => step.actorId), ["USR-tshabalala", "USR-mandla"]);
      assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "admin:approval-policy:backfill").length, 1);
      // Any other organisation without settings cannot route.
      delete store.db.state.organizations[0].approvalPolicy;
      store.db.state.organizations[0].id = "ORG-renamed";
      for (const user of store.db.state.users) if (user.orgId === ORG) user.orgId = "ORG-renamed";
      assert.equal((await startScenario("02", await cookieFor("USR-sipho"))).status, 409);
    } finally {
      store.db.loadSync(null);
    }
  });
});

describe("administrator access", () => {
  it("every admin route answers 403 in demo sign-in mode, even for an administrator, and set-password too", async () => {
    const cookie = await cookieFor(ADMIN);
    delete process.env.SAFIRI_AUTH_MODE;
    for (const [name, call] of everyAdminCall(cookie)) assert.equal((await call()).status, 403, name);
    for (const [name, call] of everyAdminCall()) assert.equal((await call()).status, 403, `${name} without a session`);
    assert.equal((await api.setPassword({ token: "x", password: newPassword() })).status, 403);
  });

  it("requires a session (401) and the admin role (403)", async () => {
    for (const [name, call] of everyAdminCall()) assert.equal((await call()).status, 401, name);
    for (const userId of ["USR-sipho", "USR-finance", "USR-mandla", "USR-naledi"]) {
      const cookie = await cookieFor(userId);
      for (const [name, call] of everyAdminCall(cookie)) assert.equal((await call()).status, 403, `${userId}: ${name}`);
    }
    assert.equal(userOf("USR-sipho").role, "director", "nothing changed");
    assert.equal(userOf("USR-sipho").deactivatedAt, undefined);
  });

  it("an administrator cannot see or change another organisation's people", async () => {
    const admin = await cookieFor(ADMIN);
    assert.equal((await api.get(OTHER_USER, admin)).status, 404);
    assert.equal((await api.patch(OTHER_USER, { role: "admin" }, admin)).status, 404);
    assert.equal((await api.deactivate(OTHER_USER, admin)).status, 404);
    assert.equal((await api.reactivate(OTHER_USER, admin)).status, 404);
    assert.equal((await api.invite(OTHER_USER, admin)).status, 404);
    assert.equal((await api.patch("USR-sipho", { managerId: OTHER_ADMIN }, admin)).status, 400);
    assert.equal((await api.create({ email: "x.y@example.test", firstName: "X", lastName: "Y", role: "employee", department: "Ops", costCentreId: "CC-OTHER" }, admin)).status, 400);
    const listed = await api.list("?q=sipho&pageSize=100", admin);
    assert.ok(listed.body.users.every((user: { id: string }) => user.id !== OTHER_USER));
    assert.equal(userOf(OTHER_USER).role, "employee");
    // The other organisation's administrator sees only their own people.
    const other = await api.list("?pageSize=100", await cookieFor(OTHER_ADMIN));
    assert.deepEqual(other.body.users.map((user: { id: string }) => user.id).sort(), [OTHER_ADMIN, OTHER_USER]);
    assert.equal((await api.get("USR-sipho", await cookieFor(OTHER_ADMIN))).status, 404);
  });
});

describe("people", () => {
  it("lists with paging and search by name or email", async () => {
    const admin = await cookieFor(ADMIN);
    const first = await api.list("?page=1&pageSize=10", admin);
    assert.equal(first.status, 200);
    assert.equal(first.body.users.length, 10);
    assert.equal(first.body.total, store.db.state.users.filter((user) => user.orgId === ORG).length);
    const second = await api.list("?page=2&pageSize=10", admin);
    assert.equal(new Set([...first.body.users, ...second.body.users].map((user: { id: string }) => user.id)).size, 20);
    assert.deepEqual(Object.keys(first.body.users[0]).sort(), ["baseCity", "baseCityName", "costCentreId", "deactivatedAt", "department", "effectiveBaseCity", "effectiveBaseCitySource", "email", "firstName", "hasPassword", "id", "lastName", "managerId", "pendingInvite", "role", "status", "tier", "travelDesk"]);

    const byName = await api.list("?q=lerato%20tshabalala", admin);
    assert.ok(byName.body.users.some((user: { id: string }) => user.id === "USR-tshabalala"));
    assert.ok(byName.body.users.every((user: { firstName: string; lastName: string }) => `${user.firstName} ${user.lastName}` === "Lerato Tshabalala"));
    const byEmail = await api.list("?q=FINANCE.OPS@", admin);
    assert.deepEqual(byEmail.body.users.map((user: { id: string }) => user.id), ["USR-finance"]);
    await api.deactivate("USR-finance", admin);
    assert.equal((await api.list("?q=finance.ops&status=active", admin)).body.total, 0);
    assert.equal((await api.list("?q=finance.ops&status=deactivated", admin)).body.total, 1);

    for (const query of ["?page=0", "?pageSize=101", "?page=x", "?status=gone", "?sort=name", `?q=${"a".repeat(101)}`]) {
      assert.equal((await api.list(query, admin)).status, 400, query);
    }
  });

  it("creates a person without a password and validates every field", async () => {
    const admin = await cookieFor(ADMIN);
    const valid = { email: " Thandi.Nkosi@SB.co.za ", firstName: "Thandi", lastName: "Nkosi", role: "employee", department: "Risk & Compliance", costCentreId: "CC-RISK-OPS-2026", managerId: "USR-sipho", tier: 2 };
    const created = await api.create(valid, admin);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const user = created.body.user;
    assert.equal(user.email, "thandi.nkosi@sb.co.za");
    assert.equal(user.hasPassword, false);
    assert.equal(user.status, "active");
    assert.equal(userOf(user.id).orgId, ORG, "always the administrator's organisation");
    assert.ok(!store.db.state.credentials.some((credential) => credential.userId === user.id), "no default password");
    const entry = store.db.state.auditLog.at(-1)!;
    assert.equal(entry.action, "admin:user:create");
    assert.equal(entry.subjectId, user.id);
    assert.equal(entry.actorId, ADMIN);

    assert.equal((await api.create(valid, admin)).status, 409, "email already used");
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ ...valid, email: "not-an-email" }, "email"],
      [{ ...valid, email: "x@y.test", firstName: "" }, "firstName"],
      [{ ...valid, email: "x@y.test", role: "superuser" }, "role"],
      [{ ...valid, email: "x@y.test", tier: 9 }, "tier"],
      [{ ...valid, email: "x@y.test", costCentreId: "CC-NOPE" }, "costCentreId"],
      [{ ...valid, email: "x@y.test", managerId: "USR-nobody" }, "managerId"],
      [{ ...valid, email: "x@y.test", password: "hunter2hunter2" }, "password"],
      [{ ...valid, email: "x@y.test", orgId: OTHER_ORG }, "orgId"],
    ];
    for (const [body, field] of bad) {
      const result = await api.create(body, admin);
      assert.equal(result.status, 400, field);
      assert.equal(result.body.field, field);
    }
  });

  it("changes role, manager and department, refuses reporting loops, and audits from/to", async () => {
    const admin = await cookieFor(ADMIN);
    const changed = await api.patch("USR-sipho", { role: "manager", managerId: "USR-mandla", department: "Investment Bank" }, admin);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(changed.body.changed.sort(), ["department", "managerId", "role"]);
    assert.equal(userOf("USR-sipho").managerId, "USR-mandla");
    const entry = store.db.state.auditLog.at(-1)!;
    assert.equal(entry.action, "admin:user:update");
    assert.deepEqual(entry.payload.changes, {
      role: { from: "director", to: "manager" },
      managerId: { from: "USR-tshabalala", to: "USR-mandla" },
      department: { from: "Risk & Compliance", to: "Investment Bank" },
    });
    // A new single-approval trip follows the new manager immediately.
    const trip = (await startScenario("03", await cookieFor("USR-sipho"))).body.trip as Trip;
    assert.deepEqual(trip.approvalWorkflow!.steps.map((step) => step.actorId), ["USR-mandla"]);

    assert.equal((await api.patch("USR-mandla", { managerId: "USR-sipho" }, admin)).status, 400, "loop");
    assert.equal((await api.patch("USR-sipho", { managerId: "USR-sipho" }, admin)).status, 400, "self");
    assert.equal((await api.patch("USR-sipho", { email: "x@y.test" }, admin)).status, 400, "email is not editable here");
    assert.equal((await api.patch("USR-sipho", {}, admin)).status, 400);
    assert.equal((await api.patch("USR-nobody", { role: "employee" }, admin)).status, 404);
    assert.equal((await api.patch("USR-sipho", { managerId: null }, admin)).status, 200);
    assert.equal(userOf("USR-sipho").managerId, undefined);
  });

  it("deactivation ends sessions at once and blocks sign-in, but keeps trips and audit history; reactivation restores sign-in", async () => {
    const admin = await cookieFor(ADMIN);
    const sipho = await cookieFor("USR-sipho");
    const trip = (await startScenario("03", sipho)).body.trip as Trip;
    const auditBefore = store.db.state.auditLog.filter((entry) => entry.actorId === "USR-sipho").length;
    assert.equal((await read(await meRoute.GET(request(undefined, { cookie: sipho })))).body.user !== null, true, "signed in before deactivation");

    const result = await api.deactivate("USR-sipho", admin);
    assert.equal(result.status, 200);
    assert.equal(result.body.user.status, "deactivated");
    assert.equal((await read(await meRoute.GET(request(undefined, { cookie: sipho })))).body.user, null, "existing session is gone");
    assert.equal((await read(await tripsRoute.GET(request(undefined, { cookie: sipho })))).status, 401);
    assert.equal((await login("USR-sipho")).status, 401, "cannot sign in with the right password");
    assert.ok(store.db.state.trips.some((candidate) => candidate.id === trip.id), "trip kept");
    assert.equal(store.db.state.auditLog.filter((entry) => entry.actorId === "USR-sipho").length, auditBefore, "audit kept");
    assert.equal((await api.deactivate("USR-sipho", admin)).status, 409);

    // Approver warnings: Lerato is named in the approval settings.
    const lerato = await api.deactivate("USR-tshabalala", admin);
    assert.deepEqual(lerato.body.warnings.approvalSettings.sort(), ["departmentHeadId", "noManagerApproverId"]);
    assert.ok(lerato.body.warnings.pendingApprovals.includes(trip.id));

    assert.equal((await api.reactivate("USR-sipho", admin)).status, 200);
    assert.equal((await read(await meRoute.GET(request(undefined, { cookie: sipho })))).body.user, null, "old session stays revoked");
    assert.equal((await login("USR-sipho")).status, 200);
    assert.equal((await api.reactivate("USR-sipho", admin)).status, 409);
    assert.deepEqual(store.db.state.auditLog.filter((entry) => entry.subjectId === "USR-sipho" && entry.action.startsWith("admin:")).map((entry) => entry.action),
      ["admin:user:deactivate", "admin:user:reactivate"]);
  });

  it("never leaves the organisation without an active administrator", async () => {
    const admin = await cookieFor(ADMIN);
    const demote = await api.patch(ADMIN, { role: "employee" }, admin);
    assert.equal(demote.status, 409);
    assert.equal(demote.body.code, "last_admin");
    assert.equal((await api.deactivate(ADMIN, admin)).status, 409);
    assert.equal(userOf(ADMIN).role, "admin");

    // With a second administrator, the first may step down.
    assert.equal((await api.patch("USR-finance", { role: "admin" }, admin)).status, 200);
    assert.equal((await api.patch(ADMIN, { role: "employee" }, admin)).status, 200);
    assert.equal((await api.list("", admin)).status, 401, "a role change signs the person out at once");
    const second = await cookieFor("USR-finance");
    assert.equal((await api.patch("USR-finance", { role: "finance" }, second)).status, 409);
    assert.equal((await api.deactivate("USR-finance", second)).status, 409);
    // A deactivated administrator does not count.
    assert.equal((await api.patch(ADMIN, { role: "admin" }, second)).status, 200);
    assert.equal((await api.deactivate(ADMIN, second)).status, 200);
    assert.equal((await api.patch("USR-finance", { role: "employee" }, second)).status, 409);
    // Another organisation's administrators never count for this one.
    assert.equal(userOf(OTHER_ADMIN).role, "admin");
  });
});

describe("password setup links", () => {
  it("a link sets the password once; the person can then sign in", async () => {
    const admin = await cookieFor(ADMIN);
    const created = await api.create({ email: "new.hire@sb.co.za", firstName: "New", lastName: "Hire", role: "employee", department: "Operations", costCentreId: "CC-OPS-HR-2026", managerId: "USR-finance" }, admin);
    const id = created.body.user.id as string;
    const invite = await api.invite(id, admin);
    assert.equal(invite.status, 201);
    assert.match(invite.body.url, /^http:\/\/safiri\.test\/set-password#token=[A-Za-z0-9_-]{43}$/);
    assert.ok(Date.parse(invite.body.expiresAt) > Date.now() + 71 * 3600_000);
    assert.equal((await api.get(id, admin)).body.user.pendingInvite, true);
    const token = tokenOf(invite.body);
    const stored = store.db.state.passwordSetupTokens.find((record) => record.userId === id)!;
    assert.equal(stored.tokenHash, createHash("sha256").update(token).digest("hex"), "only the hash is stored");
    assert.ok(!JSON.stringify(store.db.state.passwordSetupTokens).includes(token));

    assert.equal((await api.setPassword({ token, password: "short" })).status, 400, "password rules apply");
    assert.equal(stored.usedAt, undefined, "a rejected password does not use the link");
    const secret = newPassword();
    assert.equal((await api.setPassword({ token, password: secret })).status, 200);
    const again = await api.setPassword({ token, password: newPassword() });
    assert.equal(again.status, 400, "a link works once");
    assert.match(again.body.error, /invalid, already used or expired/);
    assert.equal((await login(id, secret)).status, 200);
    const view = (await api.get(id, admin)).body.user;
    assert.equal(view.hasPassword, true);
    assert.equal(view.pendingInvite, false);
    assert.equal((await api.setPassword({ token, password: secret, role: "admin" })).status, 400, "unknown fields are refused");
  });

  it("links expire, are replaced by newer ones, and die with deactivation; reset revokes sessions", async () => {
    const admin = await cookieFor(ADMIN);
    const expired = tokenOf((await api.invite("USR-naledi", admin)).body);
    const record = store.db.state.passwordSetupTokens.find((candidate) => candidate.userId === "USR-naledi")!;
    record.expiresAt = new Date(Date.now() - 1000).toISOString();
    assert.equal((await api.setPassword({ token: expired, password: newPassword() })).status, 400, "expired");

    const older = tokenOf((await api.invite("USR-naledi", admin)).body);
    const newer = tokenOf((await api.invite("USR-naledi", admin)).body);
    assert.equal((await api.setPassword({ token: older, password: newPassword() })).status, 400, "replaced by a newer link");

    // A password reset through a link ends existing sessions.
    const naledi = await cookieFor("USR-naledi");
    const secret = newPassword();
    assert.equal((await api.setPassword({ token: newer, password: secret })).status, 200);
    assert.equal((await read(await meRoute.GET(request(undefined, { cookie: naledi })))).body.user, null);
    assert.equal((await login("USR-naledi")).status, 401, "old password no longer works");
    assert.equal((await login("USR-naledi", secret)).status, 200);

    const pending = tokenOf((await api.invite("USR-mandla", admin)).body);
    await api.deactivate("USR-mandla", admin);
    assert.equal((await api.setPassword({ token: pending, password: newPassword() })).status, 400, "deactivation kills open links");
    assert.equal((await api.invite("USR-mandla", admin)).status, 409, "no links for deactivated people");

    for (const token of [undefined, 42, "", "x".repeat(500), "unknown-token"]) {
      assert.equal((await api.setPassword({ token, password: newPassword() })).status, 400);
    }
    assert.equal(setupToken.usableSetupToken(pending), undefined);
  });

  it("no password, token or hash ever reaches the audit log", async () => {
    const admin = await cookieFor(ADMIN);
    const secret = newPassword();
    const token = tokenOf((await api.invite("USR-sipho", admin)).body);
    await api.setPassword({ token, password: secret });
    const audit = JSON.stringify(store.db.state.auditLog);
    for (const issued of issuedTokens) {
      assert.ok(!audit.includes(issued), "token");
      assert.ok(!audit.includes(createHash("sha256").update(issued).digest("hex")), "token hash");
    }
    assert.ok(!audit.includes(secret), "password");
    assert.doesNotMatch(audit, /scrypt\$|passwordHash|tokenHash/);
    const actions = store.db.state.auditLog.filter((entry) => entry.subjectId === "USR-sipho").map((entry) => entry.action);
    assert.ok(actions.includes("admin:user:invite") && actions.includes("auth:password-set"));
  });
});

const stepsOf = (trip: Trip) => trip.approvalWorkflow!.steps.map((step) => `${step.key}:${step.actorId}`);
const tripOf = (id: string) => store.db.state.trips.find((trip) => trip.id === id)!;

describe("approval route is decided at submission", () => {
  it("a draft names nobody; the detail view previews the route; submission resolves it from the settings at that moment", async () => {
    const admin = await cookieFor(ADMIN);
    const sipho = await cookieFor("USR-sipho");
    const draft = await read(await startRoute.POST(request({ prompt: "明天去北京，当天返回。" }, { cookie: sipho })));
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    const trip = draft.body.trip as Trip;
    assert.equal(trip.stage, "plan");
    assert.deepEqual(trip.approvalWorkflow, { kind: "single", round: 1, steps: [] }, "no approver is fixed at creation");
    // Lerato is the expected approver but holds no access to the draft.
    assert.equal((await read(await tripRoute.GET(request(undefined, { cookie: await cookieFor("USR-tshabalala") }), params(trip.id)))).status, 404);
    const detail = await read(await tripRoute.GET(request(undefined, { cookie: sipho }), params(trip.id)));
    assert.deepEqual(detail.body.approvalPreview.steps.map((step: { actorId: string }) => step.actorId), ["USR-tshabalala"]);

    // Settings change while the trip is a draft: submission uses the new ones.
    assert.equal((await api.setPolicy({ dualApproval: { minTotalZar: 1 }, departmentHeads: { "Risk & Compliance": "USR-naledi" } }, admin)).status, 200);
    const answered = await read(await clarifyRoute.POST(request({ reply: "杭州" }, { cookie: sipho }), params(trip.id)));
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.equal((answered.body.trip as Trip).stage, "plan", "the traveller reviews the prepared cart first");
    const submitted = await advance(trip.id, { opKey: "confirm-plan", expectedStage: "plan" }, sipho);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    const routed = submitted.body.trip as Trip;
    assert.equal(routed.stage, "approve");
    assert.deepEqual(stepsOf(routed), ["approve:USR-naledi", "finance-approve:USR-mandla"]);
    const resolved = store.db.state.auditLog.findLast((entry) => entry.subjectId === trip.id && entry.action === "approval:route:resolved");
    assert.deepEqual(resolved?.payload.route, { kind: "dual", round: 1, approvers: ["approve:USR-naledi", "finance-approve:USR-mandla"] });
    assert.equal(resolved?.payload.requestedKind, "single");
    const after = await read(await tripRoute.GET(request(undefined, { cookie: sipho }), params(trip.id)));
    assert.equal(after.body.approvalPreview, undefined, "no preview once submitted");
  });

  it("amount and traveller-count triggers apply to newly submitted trips; trips already in approval keep their route", async () => {
    const admin = await cookieFor(ADMIN);
    const sipho = await cookieFor("USR-sipho");
    const before = (await startScenario("03", sipho)).body.trip as Trip;
    assert.deepEqual(stepsOf(before), ["approve:USR-tshabalala"]);
    const group = before.travellerIds.length;
    assert.ok(group >= 2, "scenario 03 is a group trip");

    assert.equal((await api.setPolicy({ dualApproval: { minTravellers: group } }, admin)).status, 200);
    const byCount = (await startScenario("03", sipho)).body.trip as Trip;
    assert.deepEqual(stepsOf(byCount), ["approve:USR-tshabalala", "finance-approve:USR-mandla"]);
    const solo = (await startScenario("05", sipho)).body.trip as Trip;
    assert.equal(solo.approvalWorkflow!.kind, "single", "below the traveller trigger");
    assert.deepEqual(stepsOf(tripOf(before.id)), ["approve:USR-tshabalala"], "in-flight trip unchanged");

    const soloTotal = solo.bookings.reduce((sum, booking) => sum + booking.amountZar, 0);
    assert.equal((await api.setPolicy({ dualApproval: { minTravellers: null, minTotalZar: soloTotal } }, admin)).status, 200);
    assert.equal(((await startScenario("05", sipho)).body.trip as Trip).approvalWorkflow!.kind, "dual", "at the amount trigger");
    assert.equal((await api.setPolicy({ dualApproval: { minTotalZar: soloTotal + 1 } }, admin)).status, 200);
    assert.equal(((await startScenario("05", sipho)).body.trip as Trip).approvalWorkflow!.kind, "single", "below the amount trigger");
    assert.equal(((await startScenario("01", sipho)).body.trip as Trip).approvalWorkflow!.kind, "self", "self-service is decided by its own allowance");
    assert.equal(tripOf(solo.id).approvalWorkflow!.kind, "single");

    // The earlier single-approval trip still completes with its recorded approver.
    const approved = await advance(before.id, { opKey: "approve" }, await cookieFor("USR-tshabalala"));
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.notEqual((approved.body.trip as Trip).stage, "finance-approve");
  });

  it("a price rise re-resolves the route for the new amount in a new round, and audits the change", async () => {
    const admin = await cookieFor(ADMIN);
    const sipho = await cookieFor("USR-sipho");
    const trip = (await startScenario("05", sipho)).body.trip as Trip;
    assert.deepEqual(stepsOf(trip), ["approve:USR-tshabalala"]);
    const total = trip.bookings.reduce((sum, booking) => sum + booking.amountZar, 0);
    // Approved earlier at well under today's cart, now waiting at search.
    const stored = tripOf(trip.id);
    stored.approvals.push({ stepId: "approve", round: 1, approverId: "USR-tshabalala", decision: "approve", decidedAt: new Date().toISOString() });
    Object.assign(stored, { stage: "search", status: "approved", approvedCapZar: Math.round(total / 2) });
    assert.equal((await api.setPolicy({ dualApproval: { minTotalZar: total } }, admin)).status, 200);

    const rerouted = await advance(trip.id, { opKey: "confirm-cart" }, sipho);
    assert.equal(rerouted.status, 200, JSON.stringify(rerouted.body));
    const now = rerouted.body.trip as Trip;
    assert.equal(now.stage, "approve");
    assert.equal(now.approvalWorkflow!.round, 2);
    assert.deepEqual(stepsOf(now), ["approve:USR-tshabalala", "finance-approve:USR-mandla"], "upgraded to two decisions");
    const entry = store.db.state.auditLog.findLast((item) => item.subjectId === trip.id && item.action === "approval:route:re-resolved")!;
    assert.deepEqual(entry.payload.from, { kind: "single", round: 1, approvers: ["approve:USR-tshabalala"] });
    assert.deepEqual(entry.payload.to, { kind: "dual", round: 2, approvers: ["approve:USR-tshabalala", "finance-approve:USR-mandla"] });
    assert.equal(entry.payload.routeChanged, true);

    // Both decisions of the new round are needed; the round-1 approval does not count.
    assert.equal((await advance(trip.id, { opKey: "approve" }, await cookieFor("USR-tshabalala"))).status, 200);
    assert.equal(tripOf(trip.id).stage, "finance-approve");
    assert.equal((await advance(trip.id, { opKey: "finance-approve" }, await cookieFor("USR-mandla"))).status, 200);
  });

  it("with real sign-in nobody is routed to approve their own trip; demonstration sign-in keeps the old behaviour", async () => {
    // Lerato has no manager and is the configured approver for people without one.
    const lerato = await cookieFor("USR-tshabalala");
    // Her own trip goes to her manager, else the finance approver (conflict of interest).
    const own = await startScenario("03", lerato);
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual(stepsOf(own.body.trip as Trip), ["approve:USR-mandla"]);
    assert.deepEqual((own.body.trip as Trip).approvalWorkflow!.steps[0].conflict, { originalActorId: "USR-tshabalala", reason: "owner", via: "finance-approver" });
    // Two-step approval naming the CFO for her own trip is refused too.
    const mandlaOwn = await startScenario("02", await cookieFor("USR-mandla"));
    assert.equal(mandlaOwn.status, 409);

    delete process.env.SAFIRI_AUTH_MODE;
    const fixture = scenarios.find((scenario) => scenario.id === "03")!;
    const demo = await read(await startRoute.POST(request({ prompt: fixture.seedPrompt, actorId: "USR-tshabalala", pipeline: "booking", tripSeed: structuredClone(fixture.seedTrip) })));
    assert.equal(demo.status, 200);
    assert.deepEqual(stepsOf(demo.body.trip as Trip), ["approve:USR-tshabalala"]);
  });
});

describe("reassigning a pending approval", () => {
  it("hands the current gate to another person: the previous approver can no longer decide, the new one can", async () => {
    const admin = await cookieFor(ADMIN);
    const trip = (await startScenario("02", await cookieFor("USR-sipho"))).body.trip as Trip;
    const deactivated = await api.deactivate("USR-tshabalala", admin);
    assert.deepEqual(deactivated.body.warnings.pendingApprovals, [trip.id]);
    await api.reactivate("USR-tshabalala", admin);

    const moved = await api.reassign(trip.id, { toUserId: "USR-naledi", reason: "Lerato is on leave", expectedStage: "approve" }, admin);
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.deepEqual({ from: moved.body.from, to: moved.body.to, stage: moved.body.stage, round: moved.body.round },
      { from: "USR-tshabalala", to: "USR-naledi", stage: "approve", round: 1 });
    assert.deepEqual(stepsOf(tripOf(trip.id)), ["approve:USR-naledi", "finance-approve:USR-mandla"]);
    const entry = store.db.state.auditLog.at(-1)!;
    assert.equal(entry.action, "admin:approval:reassign");
    assert.equal(entry.actorId, ADMIN);
    assert.deepEqual(entry.payload, { stage: "approve", round: 1, fromApproverId: "USR-tshabalala", toApproverId: "USR-naledi", reason: "Lerato is on leave" });

    const old = await advance(trip.id, { opKey: "approve" }, await cookieFor("USR-tshabalala"));
    assert.equal(old.status, 404, "the previous approver no longer holds or sees the decision");
    assert.equal(tripOf(trip.id).stage, "approve");
    assert.equal((await advance(trip.id, { opKey: "approve" }, await cookieFor("USR-naledi"))).status, 200);
    // The second gate can be reassigned too.
    assert.equal((await api.reassign(trip.id, { toUserId: "USR-finance", reason: "CFO travelling" }, admin)).status, 200);
    assert.equal((await advance(trip.id, { opKey: "finance-approve" }, await cookieFor("USR-mandla"))).status, 404);
    const done = await advance(trip.id, { opKey: "finance-approve" }, await cookieFor("USR-finance"));
    assert.equal(done.status, 200);
    assert.deepEqual((done.body.trip as Trip).approvals.map((item) => item.approverId), ["USR-naledi", "USR-finance"]);
    assert.equal((await api.reassign(trip.id, { toUserId: "USR-naledi", reason: "late" }, admin)).status, 409, "no gate is waiting any more");
  });

  it("refuses the owner, unusable people, stale or foreign trips and bad input", async () => {
    const admin = await cookieFor(ADMIN);
    const trip = (await startScenario("03", await cookieFor("USR-sipho"))).body.trip as Trip;
    const owner = await api.reassign(trip.id, { toUserId: "USR-sipho", reason: "x" }, admin);
    assert.equal(owner.status, 400);
    assert.equal(owner.body.code, "owner_cannot_approve");
    assert.equal((await api.reassign(trip.id, { toUserId: "USR-tshabalala", reason: "x" }, admin)).body.code, "same_approver");
    await api.deactivate("USR-naledi", admin);
    for (const toUserId of ["USR-naledi", OTHER_USER, "USR-nobody"]) {
      const result = await api.reassign(trip.id, { toUserId, reason: "x" }, admin);
      assert.equal(result.status, 400, toUserId);
      assert.equal(result.body.field, "toUserId");
    }
    for (const body of [{ toUserId: "USR-mandla" }, { toUserId: "USR-mandla", reason: "" }, { toUserId: 5, reason: "x" }, { toUserId: "USR-mandla", reason: "x", actorId: ADMIN }]) {
      assert.equal((await api.reassign(trip.id, body, admin)).status, 400, JSON.stringify(body));
    }
    assert.equal((await api.reassign(trip.id, { toUserId: "USR-mandla", reason: "x", expectedStage: "finance-approve" }, admin)).status, 409, "stale screen");
    assert.equal((await api.reassign("TRIP-missing", { toUserId: "USR-mandla", reason: "x" }, admin)).status, 404);
    assert.equal((await api.reassign(trip.id, { toUserId: OTHER_ADMIN, reason: "x" }, await cookieFor(OTHER_ADMIN))).status, 404, "other organisation's trip");
    assert.deepEqual(stepsOf(tripOf(trip.id)), ["approve:USR-tshabalala"], "nothing changed");
  });
});
