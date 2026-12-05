/**
 * Approvers away and their stand-ins: setting a period (self or by an
 * administrator), pending gates moving to the stand-in, the conflict cases
 * that keep a gate with the original approver, new routes while away, the
 * end of a period, "on behalf of" in the inbox, audit and outbox.
 * Real route handlers, in-memory data, network blocked. The demonstration
 * business date is 2026-09-15.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let timers: typeof import("../lib/org/timers");
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let oooRoute: typeof import("../app/api/approvals-inbox/out-of-office/route");
let oooIdRoute: typeof import("../app/api/approvals-inbox/out-of-office/[id]/route");
let inboxRoute: typeof import("../app/api/approvals-inbox/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-ooo";
const MANAGER = "USR-tshabalala"; // approves scenario 03 (single) and step 1 of 02 (department head)
const CFO = "USR-mandla";
const STAND_IN = "USR-000012"; // a manager in another department, never on these trips
const OTHER = "USR-000020";
const OWNER = "USR-sipho";
/** The routing hook in lib/pipeline/approval.ts (handed over; applied by the architect). */
const ROUTING_HOOK = readFileSync(new URL("../lib/pipeline/approval.ts", import.meta.url), "utf8").includes("applyStandIn");

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_PUBLIC_URL;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Out-of-office tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  timers = await import("../lib/org/timers");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  oooRoute = await import("../app/api/approvals-inbox/out-of-office/route");
  oooIdRoute = await import("../app/api/approvals-inbox/out-of-office/[id]/route");
  inboxRoute = await import("../app/api/approvals-inbox/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  store.db.state.users.push({
    id: ADMIN, orgId: ORG, role: "admin", tier: 3, email: "admin-ooo@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  store.db.state.organizations.push({ id: "ORG-other", name: "Other Co", country: "KE" });
  store.db.state.users.push({ id: "USR-other-org", orgId: "ORG-other", role: "manager", tier: 3, email: "x@other.test", firstName: "X", lastName: "Other", department: "Ops", costCentreId: "CC-OTHER" } as User);
  for (const userId of [ADMIN, MANAGER, CFO, STAND_IN, OWNER]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "out-of-office tests make no network requests");
});

function request(body?: unknown, opts: { cookie?: string; method?: string; url?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request(opts.url ?? "http://safiri.test/api", {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response: Response): Promise<{ status: number; body: Record<string, any>; text: string }> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body, text };
}

async function as(userId: string): Promise<string> {
  const cached = cookies.get(userId);
  if (cached) return cached;
  const user = store.db.state.users.find((candidate) => candidate.id === userId)!;
  const response = await loginRoute.POST(request({ email: user.email, password: passwords.get(userId) }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  cookies.set(userId, cookie);
  return cookie;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const tripOf = (id: string) => store.db.state.trips.find((candidate) => candidate.id === id)!;
const gate = (id: string) => tripOf(id).approvalWorkflow!.steps.find((step) => step.key === tripOf(id).stage)! as Trip["approvalWorkflow"] extends infer W ? W extends { steps: Array<infer S> } ? S & { delegation?: any } : never : never;
const audits = (action: string, tripId?: string) => store.db.state.auditLog.filter((entry) => entry.action === action && (!tripId || entry.subjectId === tripId));

async function start(id: string): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === id)!;
  const result = await read(await startRoute.POST(request({
    prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip),
  })));
  assert.equal(result.status, 200, result.text);
  return result.body.trip as Trip;
}

async function advance(tripId: string, opKey: string, actorId: string) {
  return read(await advanceRoute.POST(request({ opKey, actorId, expectedStage: tripOf(tripId).stage }), params(tripId)));
}

const away = async (body: Record<string, unknown>, cookie?: string) =>
  read(await oooRoute.POST(request(body, { cookie })));
const list = async (query = "", cookie?: string) =>
  read(await oooRoute.GET(request(undefined, { cookie, url: `http://safiri.test/api/approvals-inbox/out-of-office${query}` })));
const end = async (id: string, query = "", cookie?: string) =>
  read(await oooIdRoute.DELETE(request(undefined, { cookie, method: "DELETE", url: `http://safiri.test/api/approvals-inbox/out-of-office/${id}${query}` }), params(id)));
const inbox = async (query = "") => read(await inboxRoute.GET(request(undefined, { url: `http://safiri.test/api/approvals-inbox${query}` })));

const PERIOD = { startDate: "2026-09-14", endDate: "2026-09-18" };

describe("pending approvals move to the stand-in", () => {
  it("moves, records why, e-mails the stand-in, shows 'on behalf of', and the stand-in decides", async () => {
    const trip = await start("03");
    assert.equal(gate(trip.id).actorId, MANAGER);
    const outboxBefore = store.db.state.notificationOutbox.length;

    const created = await away({ actorId: MANAGER, standInId: STAND_IN, ...PERIOD, note: "Annual leave" });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.absence.state, "active");
    assert.equal(created.body.absence.until, "2026-09-18T22:00:00.000Z", "midnight after the last day, South African time");
    assert.deepEqual(created.body.moved.map((move: any) => [move.tripId, move.fromApproverId, move.toApproverId]), [[trip.id, MANAGER, STAND_IN]]);
    assert.deepEqual(created.body.skipped, []);

    const step = gate(trip.id);
    assert.equal(step.actorId, STAND_IN);
    assert.match(step.actorName, /Thabo/);
    assert.deepEqual({ ...step.delegation, movedAt: undefined }, {
      originalActorId: MANAGER, reason: "out-of-office", via: "stand-in", absenceId: created.body.absence.id, until: "2026-09-18T22:00:00.000Z", movedAt: undefined,
    });
    assert.equal(audits("approval:absence:create").length, 1);
    assert.equal(audits("approval:delegation:moved", trip.id).length, 1);
    const mail = store.db.state.notificationOutbox.slice(outboxBefore);
    assert.deepEqual(mail.map((row) => row.recipientId), [STAND_IN]);
    assert.match(mail[0].subject, /^On behalf of Lerato Tshabalala: Approval needed/);
    assert.match(mail[0].text, /^Lerato Tshabalala is away until 2026-09-18 and named you as stand-in/);

    const standInInbox = await inbox(`?actorId=${STAND_IN}`);
    assert.equal(standInInbox.body.items.length, 1);
    assert.equal(standInInbox.body.items[0].onBehalfOf.userId, MANAGER);
    assert.equal(standInInbox.body.items[0].onBehalfOf.name, "Lerato Tshabalala");
    assert.equal(standInInbox.body.items[0].onBehalfOf.reason, "out-of-office");
    assert.deepEqual((await inbox(`?actorId=${MANAGER}`)).body.items, []);

    await timers.runApprovalTimers();
    assert.equal(audits("approval:delegation:moved", trip.id).length, 1, "moved once");

    assert.equal((await advance(trip.id, "approve", MANAGER)).status, 403, "the person away no longer holds the decision");
    const decided = await advance(trip.id, "approve", STAND_IN);
    assert.equal(decided.status, 200, decided.text);
    assert.ok(tripOf(trip.id).approvals.some((decision) => decision.stepId === "approve" && decision.approverId === STAND_IN));
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("a stand-in who travels on the trip, or already decides its other step, does not get it", async () => {
    const single = await start("03");
    const traveller = single.travellerIds.find((id) => id !== single.ownerId)!;
    const created = await away({ actorId: MANAGER, standInId: traveller, ...PERIOD });
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(created.body.moved, []);
    assert.deepEqual(created.body.skipped.map((skip: any) => [skip.tripId, skip.reason]), [[single.id, "stand-in-is-traveller"]]);
    assert.equal(gate(single.id).actorId, MANAGER, "stays with the original approver");
    await timers.runApprovalTimers();
    assert.equal(audits("approval:delegation:skipped", single.id).length, 1, "the skip is audited once, not per call");
    assert.match((audits("approval:delegation:skipped", single.id)[0].payload as any).message, /administrator can reassign/);

  });

  it("a stand-in who already decided the other step of a two-step approval does not get the second", async () => {
    const dual = await start("02");
    assert.equal((await advance(dual.id, "approve", MANAGER)).status, 200);
    assert.equal(gate(dual.id).actorId, CFO);
    const cfoAway = await away({ actorId: CFO, standInId: MANAGER, ...PERIOD });
    assert.equal(cfoAway.status, 201, cfoAway.text);
    assert.deepEqual(cfoAway.body.skipped.map((skip: any) => skip.reason), ["stand-in-decides-other-step"]);
    assert.equal(gate(dual.id).actorId, CFO);
  });

  it("a chain of stand-ins ends at the first one who is not away; a scheduled period moves nothing yet", async () => {
    const trip = await start("03");
    assert.equal((await away({ actorId: STAND_IN, standInId: OTHER, ...PERIOD })).status, 201);
    const created = await away({ actorId: MANAGER, standInId: STAND_IN, ...PERIOD });
    assert.equal(created.status, 201, created.text);
    assert.equal(gate(trip.id).actorId, OTHER);
    assert.equal(gate(trip.id).delegation.originalActorId, MANAGER);

    const later = await start("03");
    const cfoLater = await away({ actorId: CFO, standInId: STAND_IN, startDate: "2026-09-21", endDate: "2026-09-25" });
    assert.equal(cfoLater.status, 201);
    assert.equal(cfoLater.body.absence.state, "scheduled");
    assert.deepEqual(cfoLater.body.moved, []);
    assert.ok(later.id);
  });
});

describe("new approvals while away, and after", () => {
  it("go to the stand-in while the period is active and to the approver again once it has ended", async () => {
    const created = await away({ actorId: MANAGER, standInId: STAND_IN, ...PERIOD });
    assert.equal(created.status, 201);
    const during = await start("03");
    if (ROUTING_HOOK) {
      assert.equal(gate(during.id).actorId, STAND_IN, "routed to the stand-in at submission");
      assert.equal(audits("approval:delegation:routed", during.id).length, 1);
    }
    await timers.runApprovalTimers();
    assert.equal(gate(during.id).actorId, STAND_IN);
    assert.equal(gate(during.id).delegation.originalActorId, MANAGER);

    const ended = await end(created.body.absence.id, `?actorId=${MANAGER}`);
    assert.equal(ended.status, 200, ended.text);
    assert.equal(ended.body.absence.state, "ended");
    assert.equal(audits("approval:absence:end").length, 1);
    const afterwards = await start("03");
    await timers.runApprovalTimers();
    assert.equal(gate(afterwards.id).actorId, MANAGER, "new requests go back");
    assert.equal(gate(during.id).actorId, STAND_IN, "a gate already moved stays with the stand-in");
    assert.equal((await end(created.body.absence.id, `?actorId=${MANAGER}`)).status, 409);
  });

  it("routing hook: a stand-in who travels on the new trip falls through to the conflict rule", { skip: !ROUTING_HOOK && "needs the routing hook in lib/pipeline/approval.ts" }, async () => {
    // Scenario 03 travellers are chosen from Sipho's department; pick one as Lerato's stand-in.
    const probe = await start("03");
    const traveller = probe.travellerIds.find((id) => id !== probe.ownerId)!;
    assert.equal((await away({ actorId: MANAGER, standInId: traveller, ...PERIOD })).status, 201);
    const trip = await start("03");
    const step = gate(trip.id);
    assert.equal(step.delegation?.originalActorId, MANAGER);
    assert.equal(step.conflict?.originalActorId, traveller);
    assert.equal(step.conflict?.reason, "traveller");
    assert.notEqual(step.actorId, traveller);
    assert.notEqual(step.actorId, MANAGER);
  });
});

describe("setting a period", () => {
  it("validates the period and the stand-in", async () => {
    const bad: Array<[Record<string, unknown>, number, string]> = [
      [{ standInId: MANAGER }, 400, "standInId"],
      [{ standInId: "USR-other-org" }, 400, "standInId"],
      [{ standInId: "USR-nobody" }, 400, "standInId"],
      [{ standInId: STAND_IN, startDate: "2026-09-18", endDate: "2026-09-14" }, 400, "endDate"],
      [{ standInId: STAND_IN, startDate: "2026-09-01", endDate: "2026-09-10" }, 400, "endDate"],
      [{ standInId: STAND_IN, startDate: "2027-12-01", endDate: "2027-12-02" }, 400, "startDate"],
      [{ standInId: STAND_IN, startDate: "2026-09-15", endDate: "2027-12-01" }, 400, "endDate"],
      [{ standInId: STAND_IN, startDate: "15/09/2026", endDate: "2026-09-18" }, 400, "startDate"],
      [{ standInId: STAND_IN, escalate: true }, 400, "escalate"],
      [{ standInId: STAND_IN, note: "" }, 400, "note"],
    ];
    for (const [body, status, field] of bad) {
      const result = await away({ actorId: MANAGER, ...PERIOD, ...body });
      assert.equal(result.status, status, `${JSON.stringify(body)}: ${result.text}`);
      assert.equal(result.body.field, field, JSON.stringify(body));
    }
    assert.equal((await away({ actorId: MANAGER, standInId: STAND_IN, ...PERIOD })).status, 201);
    const overlap = await away({ actorId: MANAGER, standInId: OTHER, startDate: "2026-09-17", endDate: "2026-09-20" });
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.code, "absence_overlap");
    const loop = await away({ actorId: STAND_IN, standInId: MANAGER, ...PERIOD });
    assert.equal(loop.status, 409);
    assert.equal(loop.body.code, "stand_in_loop");
    const cancelled = await away({ actorId: MANAGER, standInId: OTHER, startDate: "2026-10-01", endDate: "2026-10-02" });
    assert.equal(cancelled.status, 201);
    const gone = await end(cancelled.body.absence.id, `?actorId=${MANAGER}`);
    assert.equal(gone.body.absence.state, "cancelled", "a period that had not started is cancelled");
  });

  it("signed in: one's own period; an administrator sets anyone's; others see nothing", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const own = await away({ standInId: STAND_IN, ...PERIOD }, await as(MANAGER));
    assert.equal(own.status, 201, own.text);
    assert.equal(own.body.absence.userId, MANAGER);
    assert.equal((await away({ userId: CFO, standInId: STAND_IN, ...PERIOD }, await as(MANAGER))).status, 403);
    const byAdmin = await away({ userId: CFO, standInId: OTHER, ...PERIOD }, await as(ADMIN));
    assert.equal(byAdmin.status, 201, byAdmin.text);
    assert.equal((audits("approval:absence:create")[1].payload as any).byAdmin, true);
    assert.equal((await away({ actorId: MANAGER, standInId: STAND_IN, ...PERIOD }, await as(OWNER))).status, 400, "actorId is only for the demonstration");

    const mine = await list("", await as(MANAGER));
    assert.deepEqual(mine.body.absences.map((absence: any) => absence.userId), [MANAGER]);
    const standing = await list("", await as(STAND_IN));
    assert.deepEqual(standing.body.absences, []);
    assert.deepEqual(standing.body.standingInFor.map((absence: any) => absence.userId), [MANAGER]);
    assert.equal((await list("?scope=org", await as(MANAGER))).status, 403);
    assert.equal((await list("?scope=org", await as(ADMIN))).body.absences.length, 2);

    assert.equal((await end(own.body.absence.id, "", await as(STAND_IN))).status, 403, "the stand-in cannot end it");
    assert.equal((await end(own.body.absence.id, "", await as(OWNER))).status, 404);
    assert.equal((await end(byAdmin.body.absence.id, "", await as(ADMIN))).status, 200);
    assert.equal((await list()).status, 401);
  });
});
