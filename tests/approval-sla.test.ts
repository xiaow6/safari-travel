/**
 * Approval due times: the South African working-time calendar, the
 * administrator's setting, the approver inbox (due time, overdue flag,
 * filters, scoping) and the one-time overdue reminder through the outbox.
 * Real route handlers, in-memory data, a mocked clock, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { randomBytes } from "node:crypto";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let wt: typeof import("../lib/org/working-time");
let holidays: typeof import("../lib/expenses/holidays");
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let slaRoute: typeof import("../app/api/admin/approval-sla/route");
let inboxRoute: typeof import("../app/api/approvals-inbox/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-sla";
const MANAGER = "USR-tshabalala";
const CFO = "USR-mandla";
const OWNER = "USR-sipho";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  // Business times (decisions, submission) follow the mocked Date in these tests.
  (await import("../lib/pipeline/clock")).setBusinessClock(() => Date.now());
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_PUBLIC_URL;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Approval SLA tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  wt = await import("../lib/org/working-time");
  holidays = await import("../lib/expenses/holidays");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  slaRoute = await import("../app/api/admin/approval-sla/route");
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
    id: ADMIN, orgId: ORG, role: "admin", tier: 3, email: "admin-sla@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  for (const userId of [ADMIN, MANAGER, CFO, OWNER]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

afterEach(() => mock.timers.reset());

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "approval SLA tests make no network requests");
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
const org = () => store.db.state.organizations.find((candidate) => candidate.id === ORG)!;
const reminders = () => store.db.state.auditLog.filter((entry) => entry.action === "approval:sla:overdue");
const outbox = () => store.db.state.notificationOutbox ?? [];

/** Started the demonstration way (no sign-in). */
async function start(id: string): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === id)!;
  const result = await read(await startRoute.POST(request({
    prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip),
  })));
  assert.equal(result.status, 200, result.text);
  return result.body.trip as Trip;
}

async function advance(trip: Trip, opKey: string, actorId: string) {
  const result = await read(await advanceRoute.POST(request({ opKey, actorId, expectedStage: tripOf(trip.id).stage }), params(trip.id)));
  assert.equal(result.status, 200, result.text);
  return result.body.trip as Trip;
}

const inbox = async (query = "", cookie?: string) =>
  read(await inboxRoute.GET(request(undefined, { cookie, url: `http://safiri.test/api/approvals-inbox${query}` })));

const setClock = (iso: string) => mock.timers.setTime(Date.parse(iso));

describe("South African working time", () => {
  it("the maintained 2026/2027 list matches the Act's rules, observed Mondays included", () => {
    for (const year of wt.HOLIDAY_LIST_YEARS) {
      const listed = Object.entries(wt.SA_PUBLIC_HOLIDAYS).filter(([date]) => date.startsWith(`${year}-`));
      assert.deepEqual(new Map(listed), holidays.saPublicHolidays(year), `${year}`);
    }
    assert.equal(wt.holidayName("2026-08-10"), "National Women's Day (observed)", "9 August 2026 is a Sunday");
    assert.equal(wt.holidayName("2027-03-22"), "Human Rights Day (observed)");
    assert.equal(wt.holidayName("2027-12-27"), "Day of Goodwill (observed)");
    assert.equal(wt.holidayName("2026-03-23"), undefined, "a Saturday holiday moves nothing");
    assert.equal(wt.holidayListCovers(2028), false);
    assert.equal(wt.holidayName("2028-01-01"), "New Year's Day", "unlisted years fall back to the computed calendar");
    assert.match(wt.CALENDAR_NOTE, /Public Holidays Act 36 of 1994/);
    assert.match(wt.CALENDAR_NOTE, /yearly upkeep/);
  });

  it("adds working hours over evenings, weekends and public holidays", () => {
    const day = { startHour: 8, endHour: 17 };
    // Friday 4 Dec 2026 15:00 SAST + 4h: 2h on Friday, 2h on Monday → Monday 10:00 SAST.
    assert.equal(wt.addWorkingHours(new Date("2026-12-04T13:00:00Z"), 4, day).toISOString(), "2026-12-07T08:00:00.000Z");
    // Tuesday 15 Dec 16:00 SAST + 4h: 1h, then 16 Dec (Day of Reconciliation) is skipped → Thursday 11:00 SAST.
    assert.equal(wt.addWorkingHours(new Date("2026-12-15T14:00:00Z"), 4, day).toISOString(), "2026-12-17T09:00:00.000Z");
    // Thursday 24 Dec 16:00 SAST + 2h: Christmas, Day of Goodwill (Saturday), Sunday → Monday 28 Dec 09:00 SAST.
    assert.equal(wt.addWorkingHours(new Date("2026-12-24T14:00:00Z"), 2, day).toISOString(), "2026-12-28T07:00:00.000Z");
    // Starting on a Saturday evening: the clock starts Monday 08:00.
    assert.equal(wt.addWorkingHours(new Date("2026-12-05T18:00:00Z"), 1, day).toISOString(), "2026-12-07T07:00:00.000Z");
    // Friday 7 Aug 2026 16:00 SAST + 2h: Monday 10 Aug is the observed Women's Day → Tuesday 09:00.
    assert.equal(wt.addWorkingHours(new Date("2026-08-07T14:00:00Z"), 2, day).toISOString(), "2026-08-11T07:00:00.000Z");
    assert.equal(wt.workingHoursBetween(new Date("2026-12-04T13:00:00Z"), new Date("2026-12-07T09:00:00Z"), day), 5);
    assert.equal(wt.workingHoursBetween(new Date("2026-12-07T09:00:00Z"), new Date("2026-12-04T13:00:00Z"), day), 0);
  });
});

describe("administrator setting", () => {
  it("off until set; validated; audited; can be switched off again", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const cookie = await as(ADMIN);
    const patch = async (body: unknown, who = cookie) => read(await slaRoute.PATCH(request(body, { cookie: who, method: "PATCH" })));

    const initial = await read(await slaRoute.GET(request(undefined, { cookie })));
    assert.equal(initial.status, 200);
    assert.equal(initial.body.enabled, false);
    assert.equal(initial.body.workingHours, null, "no default is invented");
    assert.equal(initial.body.automaticDecisions, false);
    assert.match(initial.body.calendar.note, /yearly upkeep/);

    for (const [body, field] of [
      [{ workingHours: 0 }, "workingHours"], [{ workingHours: 721 }, "workingHours"], [{ workingHours: 1.3 }, "workingHours"],
      [{ workingHours: "8" }, "workingHours"], [{ workingHours: 8, dayStartHour: 17, dayEndHour: 8 }, "dayEndHour"],
      [{ workingHours: 8, dayStartHour: 7.5 }, "dayStartHour"], [{ workingHours: 8, remind: "yes" }, "remind"],
      [{ workingHours: 8, escalateTo: "USR-mandla" }, "escalateTo"], [{ remind: false }, "workingHours"],
      [{ workingHours: null, remind: false }, "remind"],
    ] as const) {
      const result = await patch(body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.body.field, field, JSON.stringify(body));
    }
    assert.equal(org().approvalSla, undefined);

    const set = await patch({ workingHours: 16, dayStartHour: 8, dayEndHour: 17 });
    assert.equal(set.status, 200, set.text);
    assert.equal(set.body.enabled, true);
    assert.equal(set.body.workingHours, 16);
    assert.equal(set.body.remind, true);
    assert.equal(set.body.changed, true);
    assert.equal(set.body.updatedBy, ADMIN);
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "admin:approval-sla:update");
    assert.equal(audit.length, 1);
    assert.deepEqual((audit[0].payload as any).from, null);
    assert.equal((audit[0].payload as any).to.workingHours, 16);

    const same = await patch({ workingHours: 16 });
    assert.equal(same.body.changed, false);
    assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "admin:approval-sla:update").length, 1, "no change, no audit");

    const off = await patch({ workingHours: null });
    assert.equal(off.status, 200);
    assert.equal(off.body.enabled, false);
    assert.equal(org().approvalSla, undefined);

    const denied = await patch({ workingHours: 8 }, await as(MANAGER));
    assert.equal(denied.status, 403);
    assert.equal((await read(await slaRoute.GET(request(undefined)))).status, 401);
  });
});

describe("approver inbox", () => {
  it("due time in working hours, one reminder once overdue, filters, cleared by the decision", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-04T13:00:00Z") }); // Friday 15:00 SAST
    org().approvalSla = { workingHours: 4, dayStartHour: 8, dayEndHour: 17, remind: true };
    const trip = await start("03");
    assert.equal(trip.stage, "approve");

    let result = await inbox(`?actorId=${MANAGER}`);
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.items.length, 1);
    let item = result.body.items[0];
    assert.equal(item.tripId, trip.id);
    assert.equal(item.stage, "approve");
    assert.equal(item.approverId, MANAGER);
    assert.equal(item.routeType, "single");
    assert.equal(item.amountZar, 29860);
    assert.equal(item.waitingSince, "2026-12-04T13:00:00.000Z");
    assert.equal(item.dueAt, "2026-12-07T08:00:00.000Z", "two hours on Friday, two on Monday");
    assert.equal(item.overdue, false);
    assert.equal(item.reminderSentAt, null);
    assert.deepEqual(result.body.counts, { total: 1, overdue: 0 });
    assert.equal(result.body.sla.workingHours, 4);
    assert.match(result.body.calendar.note, /Public Holidays Act/);
    const before = outbox().length;
    assert.equal(reminders().length, 0);

    setClock("2026-12-07T09:00:00Z"); // Monday 11:00 SAST
    result = await inbox(`?actorId=${MANAGER}`);
    item = result.body.items[0];
    assert.equal(item.overdue, true);
    assert.equal(item.workingHoursWaited, 5);
    assert.equal(item.overdueWorkingHours, 1);
    assert.deepEqual(result.body.counts, { total: 1, overdue: 1 });
    assert.equal(reminders().length, 1);
    assert.equal(item.reminderSentAt, reminders()[0].at);
    const sent = outbox().slice(before);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].recipientId, MANAGER);
    // The dedicated approval-overdue template (lib/notify) replaces lib/org's row in the same transaction.
    assert.equal(sent[0].kind as string, "approval-overdue");
    assert.equal(sent[0].status, "pending");
    assert.match(sent[0].subject, /^Overdue approval: /);
    assert.match(sent[0].text, /was due by 7 Dec 2026 10:00 SAST/);
    assert.match(sent[0].text, /nothing happens automatically/);
    assert.match(sent[0].html, /was due by 7 Dec 2026 10:00 SAST/);
    assert.equal(tripOf(trip.id).stage, "approve", "nothing is decided automatically");

    setClock("2026-12-08T09:00:00Z");
    await inbox(`?actorId=${MANAGER}`);
    await inbox();
    assert.equal(reminders().length, 1, "one reminder, not one per poll");
    assert.equal(outbox().length, before + 1);

    const count = async (query: string) => (await inbox(query)).body.items.length;
    assert.equal(await count("?overdue=true"), 1);
    assert.equal(await count("?overdue=false"), 0);
    assert.equal(await count("?minAmount=30000"), 0);
    assert.equal(await count("?maxAmount=30000&minAmount=29860"), 1);
    assert.equal(await count("?routeType=dual"), 0);
    assert.equal(await count("?routeType=single"), 1);
    assert.equal(await count(`?traveller=${OWNER}`), 1);
    assert.equal(await count("?traveller=USR-nobody"), 0);
    assert.equal(await count(`?actorId=${CFO}`), 0);
    for (const query of ["?overdue=yes", "?minAmount=-1", "?minAmount=abc", "?minAmount=10&maxAmount=5", "?routeType=triple", "?scope=all", "?status=open"]) {
      assert.equal((await inbox(query)).status, 400, query);
    }

    await advance(trip, "approve", MANAGER);
    assert.equal((await inbox()).body.items.length, 0, "decided gates leave the inbox");
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("dual route: the CFO's gate waits from the first decision; reminders can be switched off", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T12:00:00Z") }); // Tuesday 14:00 SAST
    org().approvalSla = { workingHours: 4, dayStartHour: 8, dayEndHour: 17, remind: false };
    const trip = await start("02");
    setClock("2026-12-15T14:00:00Z"); // 16:00 SAST
    await advance(trip, "approve", MANAGER);
    const result = await inbox(`?actorId=${CFO}`);
    assert.equal(result.body.items.length, 1);
    const item = result.body.items[0];
    assert.equal(item.stage, "finance-approve");
    assert.equal(item.routeType, "dual");
    assert.equal(item.waitingSince, "2026-12-15T14:00:00.000Z");
    assert.equal(item.dueAt, "2026-12-17T09:00:00.000Z", "16 December is a public holiday");

    setClock("2026-12-18T09:00:00Z");
    const later = await inbox(`?actorId=${CFO}`);
    assert.equal(later.body.items[0].overdue, true);
    assert.equal(reminders().length, 0, "remind: false sends nothing");
    assert.equal(later.body.items[0].reminderSentAt, null);
  });

  it("without a setting there is no due time and no reminder", async () => {
    const trip = await start("03");
    const result = await inbox();
    const item = result.body.items.find((candidate: any) => candidate.tripId === trip.id);
    assert.equal(item.dueAt, null);
    assert.equal(item.overdue, false);
    assert.equal(result.body.sla.enabled, false);
    assert.equal(reminders().length, 0);
  });

  it("signed in: an approver sees their own gates; scope=org is for administrators", async () => {
    const trip = await start("03");
    process.env.SAFIRI_AUTH_MODE = "required";
    const mine = await inbox("", await as(MANAGER));
    assert.equal(mine.status, 200, mine.text);
    assert.deepEqual(mine.body.items.map((item: any) => item.tripId), [trip.id]);
    assert.deepEqual((await inbox("", await as(OWNER))).body.items, [], "the traveller approves nothing");
    assert.equal((await inbox("?scope=org", await as(OWNER))).status, 403);
    assert.equal((await inbox("?scope=org", await as(MANAGER))).status, 403);
    const all = await inbox("?scope=org", await as(ADMIN));
    assert.equal(all.status, 200);
    assert.ok(all.body.items.some((item: any) => item.tripId === trip.id));
    assert.ok(all.body.items.every((item: any) => tripOf(item.tripId).orgId === ORG));
    assert.equal((await inbox(`?actorId=${MANAGER}`, await as(OWNER))).status, 400, "the session decides who you are");
    assert.equal((await inbox()).status, 401);
  });
});
