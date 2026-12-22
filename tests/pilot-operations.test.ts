/**
 * Round 10, pilot operations: the travel desk's record of real tickets on
 * booked (simulated) trips with price checks by the approver (G1), money and
 * date wording in expense rule messages (G2), who is travelling (G3), pilot
 * feedback (G4) and the approvers' daily digest (G5).
 * Real route handlers, sign-in required, in-memory data, documents in a
 * temporary directory, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let timers: typeof import("../lib/org/timers");
let types: typeof import("../lib/expenses/types");
let loginRoute: typeof import("../app/api/auth/login/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let userRoute: typeof import("../app/api/admin/users/[id]/route");
let deskTrips: typeof import("../app/api/travel-desk/trips/route");
let deskTrip: typeof import("../app/api/travel-desk/trips/[id]/route");
let deskItem: typeof import("../app/api/travel-desk/trips/[id]/items/[key]/route");
let deskIssue: typeof import("../app/api/travel-desk/trips/[id]/items/[key]/issue/route");
let deskReopen: typeof import("../app/api/travel-desk/trips/[id]/items/[key]/reopen/route");
let deskPrice: typeof import("../app/api/travel-desk/trips/[id]/items/[key]/price-decision/route");
let deskFile: typeof import("../app/api/travel-desk/trips/[id]/items/[key]/file/route");
let priceReviews: typeof import("../app/api/travel-desk/price-reviews/route");
let toleranceRoute: typeof import("../app/api/admin/fulfilment-tolerance/route");
let travellingRoute: typeof import("../app/api/travelling/route");
let feedbackRoute: typeof import("../app/api/feedback/route");
let adminFeedback: typeof import("../app/api/admin/feedback/route");
let adminFeedbackId: typeof import("../app/api/admin/feedback/[id]/route");
let digestRoute: typeof import("../app/api/admin/approval-digest/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
let fileDir: string;
const cookies = new Map<string, string>();
const passwords = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-r10";
const OWNER = "USR-sipho";
const OTHER_ORG = "ORG-other-r10";
const OTHER_ADMIN = "USR-other-admin-r10";
const PNG = (): Uint8Array<ArrayBuffer> => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(64)]);
let DESK: string;
let OUTSIDER: string;

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  fileDir = await mkdtemp(join(tmpdir(), "safiri-r10-files-"));
  process.env.SAFIRI_RECEIPT_FILE_DIR = fileDir;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Pilot operations tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  timers = await import("../lib/org/timers");
  types = await import("../lib/expenses/types");
  loginRoute = await import("../app/api/auth/login/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  userRoute = await import("../app/api/admin/users/[id]/route");
  deskTrips = await import("../app/api/travel-desk/trips/route");
  deskTrip = await import("../app/api/travel-desk/trips/[id]/route");
  deskItem = await import("../app/api/travel-desk/trips/[id]/items/[key]/route");
  deskIssue = await import("../app/api/travel-desk/trips/[id]/items/[key]/issue/route");
  deskReopen = await import("../app/api/travel-desk/trips/[id]/items/[key]/reopen/route");
  deskPrice = await import("../app/api/travel-desk/trips/[id]/items/[key]/price-decision/route");
  deskFile = await import("../app/api/travel-desk/trips/[id]/items/[key]/file/route");
  priceReviews = await import("../app/api/travel-desk/price-reviews/route");
  toleranceRoute = await import("../app/api/admin/fulfilment-tolerance/route");
  travellingRoute = await import("../app/api/travelling/route");
  feedbackRoute = await import("../app/api/feedback/route");
  adminFeedback = await import("../app/api/admin/feedback/route");
  adminFeedbackId = await import("../app/api/admin/feedback/[id]/route");
  digestRoute = await import("../app/api/admin/approval-digest/route");
});

beforeEach(async () => {
  delete process.env.SAFIRI_AUTH_MODE;
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  cookies.clear();
  passwords.clear();
  const state = store.db.state;
  const person = (id: string, orgId: string, role: User["role"]): User => ({
    id, orgId, role, tier: 3, email: `${id.toLowerCase()}@example.test`, firstName: "Test", lastName: id, department: "Operations",
    costCentreId: orgId === ORG ? "CC-OPS-HR-2026" : "CC-OTHER-R10",
  });
  state.users.push(person(ADMIN, ORG, "admin"));
  state.organizations.push({ id: OTHER_ORG, name: "Other Co", country: "KE" });
  state.users.push(person(OTHER_ADMIN, OTHER_ORG, "admin"));
  const employees = state.users.filter((user) => user.orgId === ORG && user.role === "employee" && !user.deactivatedAt && user.id !== OWNER);
  DESK = employees[0].id;
  OUTSIDER = employees[employees.length - 1].id;
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_RECEIPT_FILE_DIR;
  await rm(fileDir, { recursive: true, force: true });
  assert.equal(networkCalls, 0, "no network requests");
});

const required = () => { process.env.SAFIRI_AUTH_MODE = "required"; };
async function as(userId: string): Promise<string> {
  const cached = cookies.get(userId);
  if (cached) return cached;
  if (!passwords.has(userId)) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
  const user = store.db.state.users.find((candidate) => candidate.id === userId)!;
  const response = await loginRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: user.email, password: passwords.get(userId) }) }));
  assert.equal(response.status, 200, `${userId} signs in`);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  cookies.set(userId, cookie);
  return cookie;
}
async function read(response: Response): Promise<{ status: number; body: Record<string, any>; text: string; headers: Headers }> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body, text, headers: response.headers };
}
const req = async (userId: string, method: string, body?: unknown, url = "http://safiri.test/api") =>
  new Request(url, { method, headers: { "content-type": "application/json", cookie: await as(userId) }, body: body === undefined ? undefined : JSON.stringify(body) });
const tripParams = (id: string) => ({ params: Promise.resolve({ id }) });
const itemParams = (id: string, key: string) => ({ params: Promise.resolve({ id, key }) });
const tripOf = (id: string) => store.db.state.trips.find((trip) => trip.id === id)!;

/** Scenario 03 (five travellers to Cape Town) through approval to booked, in demo mode. */
async function bookedTrip(): Promise<{ trip: Trip; approver: string }> {
  const fixture = scenarios.find((scenario) => scenario.id === "03")!;
  const trip = await store.db.tx(() => runner.startTrip(fixture.seedPrompt, { initiatorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip) as Partial<Trip> }));
  const approver = trip.approvalWorkflow!.steps.find((step) => step.key === "approve")!.actorId;
  // A delivered booking closes by itself (round 10, R3): only the approval is a click.
  for (const [opKey, expectedStage] of [["approve", "approve"]]) {
    const response = await advanceRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opKey, expectedStage }) }), tripParams(trip.id));
    assert.equal(response.status, 200, await response.clone().text());
  }
  const done = tripOf(trip.id);
  assert.equal(done.status, "booked");
  assert.ok(done.paymentRecord);
  return { trip: done, approver };
}

async function grantDesk() {
  const granted = await read(await userRoute.PATCH(await req(ADMIN, "PATCH", { travelDesk: true }), tripParams(DESK)));
  assert.equal(granted.status, 200, granted.text);
  assert.deepEqual(granted.body.changed, ["travelDesk"]);
  assert.equal(granted.body.user.travelDesk, true);
}

const record = async (userId: string, tripId: string, key: string, body: Record<string, unknown>, file?: Uint8Array<ArrayBuffer>) => {
  if (!file) return read(await deskItem.PATCH(await req(userId, "PATCH", body), itemParams(tripId, key)));
  const form = new FormData();
  form.set("data", JSON.stringify(body));
  form.set("file", new File([file], "e-ticket.png", { type: "image/png" }));
  return read(await deskItem.PATCH(new Request("http://safiri.test/api", { method: "PATCH", headers: { cookie: await as(userId) }, body: form }), itemParams(tripId, key)));
};
const issue = async (userId: string, tripId: string, key: string) => read(await deskIssue.POST(await req(userId, "POST", {}), itemParams(tripId, key)));

describe("travel desk (G1)", () => {
  it("records, checks prices with the approver, issues every leg and tells the travellers", async () => {
    const { trip, approver } = await bookedTrip();
    required();
    assert.equal((await read(await deskTrips.GET(await req(DESK, "GET")))).status, 403, "not the desk until granted");
    await grantDesk();
    const queue = await read(await deskTrips.GET(await req(DESK, "GET")));
    assert.equal(queue.status, 200, queue.text);
    const row = queue.body.trips.find((candidate: any) => candidate.tripId === trip.id);
    assert.ok(row, "the booked trip is in the queue");
    assert.equal(row.state, "to-issue");
    assert.deepEqual(queue.body.tolerance, { percent: 5, zar: 500, updatedAt: null, updatedBy: null, isDefault: true });
    const items: any[] = row.items;
    assert.equal(items.length, trip.bookings.filter((leg) => leg.status !== "cancelled").length);
    const flight = items.find((item) => item.kind === "flight");
    const other = items.filter((item) => item !== flight);
    assert.ok(flight && other.length, "a flight and at least one other leg");
    assert.ok(flight.missing.includes("the e-ticket"));

    // Within tolerance (+R 100): no review; the reference is still missing.
    const first = other[0];
    let result = await record(DESK, trip.id, first.legKey, { paidAmount: first.approvedZar + 100, paidCurrency: "ZAR", updatedAt: null });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.item.differenceZar, 100);
    assert.equal(result.body.item.priceReview, null);
    const incomplete = await issue(DESK, trip.id, first.legKey);
    assert.equal(incomplete.status, 409);
    assert.equal(incomplete.body.code, "incomplete");
    assert.match(incomplete.body.error, /reference|confirmation number/);
    const stale = await record(DESK, trip.id, first.legKey, { supplierReference: "X", updatedAt: "2020-01-01T00:00:00.000Z" });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "item_changed");
    result = await record(DESK, trip.id, first.legKey, { supplier: "Protea Hotel Fire & Ice", supplierReference: "HC-88231", updatedAt: result.body.item.updatedAt });
    assert.equal(result.status, 200, result.text);
    assert.equal((await issue(DESK, trip.id, first.legKey)).status, 200);
    assert.equal((await issue(DESK, trip.id, first.legKey)).body.code, "item_issued");

    // Above tolerance, paid in dollars at the reference rate: the approver decides.
    await store.db.tx(() => {
      const org = store.db.state.organizations.find((candidate) => candidate.id === ORG)!;
      org.referenceRates = { rates: [{ currency: "USD", date: "2026-09-10", zarPerUnit: 18, enteredBy: ADMIN, enteredAt: new Date().toISOString() }], updatedAt: new Date().toISOString(), updatedBy: ADMIN };
    });
    const dollars = Math.ceil((flight.approvedZar * 1.2) / 18);
    const noRate = await record(DESK, trip.id, flight.legKey, { paidAmount: dollars, paidCurrency: "EUR", paidOn: "2026-09-10" });
    assert.equal(noRate.status, 400);
    assert.equal(noRate.body.code, "rate_missing");
    assert.match(noRate.body.error, /10 Sept 2026/);
    const before = store.db.state.notificationOutbox.length;
    result = await record(DESK, trip.id, flight.legKey, { supplier: "FlySafair", supplierReference: "PNR7QX", paidAmount: dollars, paidCurrency: "USD", paidOn: "2026-09-10" });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.item.paid.amountZar, dollars * 18);
    assert.equal(result.body.item.paid.fx.source, "table");
    assert.equal(result.body.item.overTolerance, true);
    assert.equal(result.body.item.priceReview.state, "pending");
    assert.equal(result.body.item.priceReview.approverId, approver);
    const mail = store.db.state.notificationOutbox.slice(before).find((row) => row.recipientId === approver);
    assert.ok(mail, "the approver is e-mailed");
    assert.equal(mail.kind as string, "price-review");
    assert.doesNotMatch(mail.text, /\d{4}-\d{2}-\d{2}|,\d{2}\b/, "human dates and one money format");
    const waiting = await issue(DESK, trip.id, flight.legKey);
    assert.equal(waiting.status, 409);
    assert.equal(waiting.body.code, "price_review_pending");

    // The approver sees it, must give a reason to decline, and the desk records a new price.
    const reviews = await read(await priceReviews.GET(await req(approver, "GET")));
    assert.equal(reviews.body.reviews.length, 1);
    assert.equal((await read(await priceReviews.GET(await req(DESK, "GET")))).body.reviews.length, 0);
    assert.equal((await read(await deskPrice.POST(await req(DESK, "POST", { decision: "approve" }), itemParams(trip.id, flight.legKey)))).status, 403, "the desk does not decide");
    assert.equal((await read(await deskPrice.POST(await req(approver, "POST", { decision: "decline" }), itemParams(trip.id, flight.legKey)))).body.code, "note_required");
    const declined = await read(await deskPrice.POST(await req(approver, "POST", { decision: "decline", note: "Too expensive; book the earlier flight." }), itemParams(trip.id, flight.legKey)));
    assert.equal(declined.status, 200, declined.text);
    assert.equal(declined.body.item.priceReview.state, "declined");
    assert.equal((await issue(DESK, trip.id, flight.legKey)).body.code, "price_declined");
    result = await record(DESK, trip.id, flight.legKey, { paidAmount: flight.approvedZar + 400, paidCurrency: "ZAR", paidOn: "2026-09-10" });
    assert.equal(result.body.item.priceReview, null, "a price within tolerance clears the review");
    assert.equal((await issue(DESK, trip.id, flight.legKey)).body.code, "incomplete", "a flight needs its e-ticket");
    result = await record(DESK, trip.id, flight.legKey, {}, PNG());
    assert.equal(result.status, 200, result.text);
    assert.ok(result.body.item.fileUrl);

    // A further leg above tolerance that the approver approves.
    const rest = other.slice(1);
    for (const item of rest) {
      result = await record(DESK, trip.id, item.legKey, { supplierReference: `REF-${item.legKey.length}`, paidAmount: item.approvedZar + 5000, paidCurrency: "ZAR" });
      assert.equal(result.body.item.priceReview.state, "pending");
      const ok = await read(await deskPrice.POST(await req(approver, "POST", { decision: "approve" }), itemParams(trip.id, item.legKey)));
      assert.equal(ok.status, 200, ok.text);
    }

    // Issue the rest: the last one completes the trip and e-mails the owner and every traveller.
    const mailsBefore = store.db.state.notificationOutbox.length;
    let completed = false;
    for (const item of [flight, ...rest]) {
      const issued = await issue(DESK, trip.id, item.legKey);
      assert.equal(issued.status, 200, issued.text);
      completed = issued.body.completed;
    }
    assert.equal(completed, true);
    const told = store.db.state.notificationOutbox.slice(mailsBefore).filter((row) => (row.kind as string) === "tickets-issued");
    const expected = new Set([trip.ownerId, ...trip.travellerIds].filter((id) => !store.db.state.users.find((user) => user.id === id)!.deactivatedAt));
    assert.deepEqual(new Set(told.map((row) => row.recipientId)), expected);
    for (const row of told) {
      assert.match(row.text, /PNR7QX/);
      assert.doesNotMatch(row.text, /\bR\s?\d|ZAR/, "no amounts for travellers");
    }
    const done = await read(await deskTrips.GET(await req(DESK, "GET", undefined, "http://safiri.test/api?state=issued")));
    assert.equal(done.body.trips[0].state, "issued");

    // A fellow traveller sees references and documents, without money; an outsider sees nothing.
    const traveller = trip.travellerIds.find((id) => id !== trip.ownerId && id !== approver && id !== DESK)!;
    const view = await read(await deskTrip.GET(await req(traveller, "GET"), tripParams(trip.id)));
    assert.equal(view.status, 200, view.text);
    assert.equal(view.body.fulfilment.state, "issued");
    assert.equal(view.body.fulfilment.paidTotalZar, null);
    assert.ok(view.body.fulfilment.items.every((item: any) => item.approvedZar === null && item.paid === null && item.priceReview === null));
    const ticket = await deskFile.GET(await req(traveller, "GET"), itemParams(trip.id, flight.legKey));
    assert.equal(ticket.status, 200);
    assert.equal(ticket.headers.get("content-type"), "image/png");
    const outsider = trip.travellerIds.includes(OUTSIDER) ? null : OUTSIDER;
    if (outsider) {
      assert.equal((await deskTrip.GET(await req(outsider, "GET"), tripParams(trip.id))).status, 404);
      assert.equal((await deskFile.GET(await req(outsider, "GET"), itemParams(trip.id, flight.legKey))).status, 404);
    }
    assert.equal((await deskTrip.GET(await req(OTHER_ADMIN, "GET"), tripParams(trip.id))).status, 404, "another organisation's desk sees nothing");

    // Reopen needs a reason and makes the trip not fully issued again.
    assert.equal((await read(await deskReopen.POST(await req(DESK, "POST", {}), itemParams(trip.id, first.legKey)))).body.code, "reason_required");
    const reopened = await read(await deskReopen.POST(await req(DESK, "POST", { reason: "The hotel changed the confirmation number." }), itemParams(trip.id, first.legKey)));
    assert.equal(reopened.status, 200, reopened.text);
    assert.equal(reopened.body.fulfilment.state, "to-issue");
    assert.equal(tripOf(trip.id).fulfilment!.completedAt, undefined);

    // The trip's stage and status are untouched: a record, not a state machine.
    assert.equal(tripOf(trip.id).stage, "done");
    assert.equal(tripOf(trip.id).status, "booked");
    const actions = store.db.state.auditLog.filter((entry) => entry.subjectId === trip.id && entry.action.startsWith("travel-desk:")).map((entry) => entry.action);
    for (const action of ["travel-desk:item:record", "travel-desk:item:issued", "travel-desk:price:declined", "travel-desk:price:approved", "travel-desk:trip:issued", "travel-desk:item:reopened"]) assert.ok(actions.includes(action), action);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("the tolerance is the administrator's; a change request waiting stops the desk", async () => {
    const { trip } = await bookedTrip();
    required();
    await grantDesk();
    const set = await read(await toleranceRoute.PATCH(await req(ADMIN, "PATCH", { percent: 10, zar: 1000, updatedAt: null })));
    assert.equal(set.status, 200, set.text);
    assert.deepEqual(set.body.changed, ["percent", "zar"]);
    assert.equal((await read(await toleranceRoute.PATCH(await req(ADMIN, "PATCH", { percent: 3, updatedAt: null })))).body.code, "settings_changed");
    assert.equal((await read(await toleranceRoute.PATCH(await req(ADMIN, "PATCH", { percent: -1 })))).status, 400);
    assert.equal((await read(await toleranceRoute.GET(await req(DESK, "GET")))).status, 403);
    const leg = (await read(await deskTrip.GET(await req(DESK, "GET"), tripParams(trip.id)))).body.fulfilment.items[0];
    const within = await record(DESK, trip.id, leg.legKey, { paidAmount: leg.approvedZar + 900, paidCurrency: "ZAR" });
    assert.equal(within.body.item.priceReview, null, "R 900 more is within R 1 000 and 10 %");

    // The owner asks for a change: the trip waits for a decision and the desk stops.
    process.env.SAFIRI_AUTH_MODE = "demo";
    const asked = await advanceRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opKey: "request-cancellation", expectedStage: "done", args: { reason: "The client cancelled the review." } }) }), tripParams(trip.id));
    assert.equal(asked.status, 200, await asked.clone().text());
    required();
    const blocked = await record(DESK, trip.id, leg.legKey, { supplierReference: "ABC" });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "change_pending", blocked.text);
    const queued = await read(await deskTrips.GET(await req(DESK, "GET")));
    assert.equal(queued.body.trips.find((row: any) => row.tripId === trip.id).state, "change-pending");
    assert.equal(queued.body.counts.changePending, 1);
  });
});

describe("expense wording (G2)", () => {
  it("one money format and human dates in rule messages", async () => {
    assert.equal(types.randText(1200), "R\u00A01\u00A0200.00");
    assert.equal(types.randText(262.4), "R\u00A0262.40");
    assert.equal(types.randText(-30), "−R\u00A030.00");
    assert.equal(types.dayText("2026-09-12"), "12 Sept 2026");
    assert.equal(types.dayText("2026-09-12", { weekday: true }), "Saturday 12 Sept 2026");
    const { EXPENSE_RULES } = await import("../lib/expenses/rules");
    const weekend = EXPENSE_RULES.find((rule) => rule.id === "weekend-holiday")!;
    const hit = weekend.evaluate({ date: "2026-09-12" } as never, {} as never, { weekends: true, publicHolidays: true });
    assert.equal(hit!.message, "12 Sept 2026 is a Saturday; check it was business travel.");
  });
});

describe("who is travelling (G3)", () => {
  it("organisation-wide for administrators and finance, the reporting line for managers, never money or profile values", async () => {
    const { trip, approver } = await bookedTrip();
    required();
    const url = `http://safiri.test/api?from=${trip.startDate.slice(0, 10)}&to=${trip.endDate.slice(0, 10)}`;
    const admin = await read(await travellingRoute.GET(await req(ADMIN, "GET", undefined, url)));
    assert.equal(admin.status, 200, admin.text);
    assert.equal(admin.body.scope, "organisation");
    const rows = admin.body.travellers.filter((row: any) => row.tripId === trip.id);
    assert.equal(rows.length, new Set(trip.travellerIds).size);
    assert.ok(rows.every((row: any) => row.bookingStatus === "booked" && row.destination === trip.destination));
    assert.doesNotMatch(admin.text, /amount|Zar|passport|dateOfBirth|sfe1\./i);
    const finance = await read(await travellingRoute.GET(await req("USR-finance", "GET", undefined, url)));
    assert.equal(finance.status, 200);
    const manager = await read(await travellingRoute.GET(await req(approver, "GET", undefined, url)));
    assert.equal(manager.status, 200, manager.text);
    assert.equal(manager.body.scope, "reports");
    assert.ok(manager.body.travellers.some((row: any) => row.tripId === trip.id), "the trip they approved");
    const employee = store.db.state.users.find((user) => user.orgId === ORG && user.role === "employee" && !user.travelDesk && !user.deactivatedAt)!;
    assert.equal((await travellingRoute.GET(await req(employee.id, "GET", undefined, url))).status, 403);
    const elsewhere = await read(await travellingRoute.GET(await req(ADMIN, "GET", undefined, "http://safiri.test/api?date=2020-01-01")));
    assert.equal(elsewhere.body.travellers.length, 0);
    const other = await read(await travellingRoute.GET(await req(OTHER_ADMIN, "GET", undefined, url)));
    assert.equal(other.body.travellers.length, 0, "another organisation sees none of these");
    for (const query of ["from=2026-09-10&to=2026-09-01", "date=yesterday", "from=2026-01-01&to=2026-12-31", "colour=red", "date=2026-09-10&from=2026-09-10"]) {
      assert.equal((await travellingRoute.GET(await req(ADMIN, "GET", undefined, `http://safiri.test/api?${query}`))).status, 400, query);
    }
  });
});

describe("feedback (G4)", () => {
  it("anyone signed in sends a note; limited per person; administrators list and mark them handled", async () => {
    required();
    for (let n = 1; n <= 5; n += 1) {
      const sent = await read(await feedbackRoute.POST(await req(OWNER, "POST", { page: "trips", text: `Note number ${n}.` })));
      assert.equal(sent.status, 201, sent.text);
    }
    const limited = await read(await feedbackRoute.POST(await req(OWNER, "POST", { page: "trips", text: "One more." })));
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, "rate_limited");
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.equal((await read(await feedbackRoute.POST(await req(OUTSIDER, "POST", { page: "hub", text: "ok" })))).status, 400, "a few words at least");
    assert.equal((await read(await feedbackRoute.POST(await req(OUTSIDER, "POST", { page: "hub", text: "About a trip.", tripId: "TRIP-nope" })))).body.field, "tripId");

    const list = await read(await adminFeedback.GET(await req(ADMIN, "GET")));
    assert.equal(list.status, 200, list.text);
    assert.equal(list.body.total, 5);
    assert.equal(list.body.notes[0].text, "Note number 5.", "newest first");
    const id = list.body.notes[0].id;
    assert.equal((await adminFeedbackId.PATCH(await req(OTHER_ADMIN, "PATCH", { handled: true }), tripParams(id))).status, 404);
    const handled = await read(await adminFeedbackId.PATCH(await req(ADMIN, "PATCH", { handled: true, note: "Fixed in the next build." }), tripParams(id)));
    assert.equal(handled.status, 200, handled.text);
    assert.equal(handled.body.note.handled, true);
    const counts = (await read(await adminFeedback.GET(await req(ADMIN, "GET", undefined, "http://safiri.test/api?state=all")))).body.counts;
    assert.deepEqual(counts, { open: 4, handled: 1 });
    assert.equal((await adminFeedback.GET(await req(OWNER, "GET"))).status, 403);
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "feedback:create");
    assert.equal(audit.length, 5);
    assert.ok(audit.every((entry) => !JSON.stringify(entry.payload).includes("Note number")), "the audit records that a note was sent, not its text");
  });
});

describe("approvers' daily digest (G5)", () => {
  it("off by default; once a day from the organisation's hour, to approvers with something waiting", async () => {
    const fixture = scenarios.find((scenario) => scenario.id === "03")!;
    const trip = await store.db.tx(() => runner.startTrip(fixture.seedPrompt, { initiatorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip) as Partial<Trip> }));
    assert.equal(trip.stage, "approve");
    const approver = trip.approvalWorkflow!.steps.find((step) => step.key === "approve")!.actorId;
    required();
    const morning = new Date("2026-12-22T06:30:00Z"); // 08:30 in South Africa
    const digests = () => store.db.state.notificationOutbox.filter((row) => (row.kind as string) === "approval-digest");
    assert.deepEqual((await timers.runApprovalTimers(morning)).digests, [], "off by default");

    const preview = await read(await digestRoute.GET(await req(ADMIN, "GET", undefined, `http://safiri.test/api?preview=${approver}`)));
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.body.settings.enabled, false);
    assert.equal(preview.body.preview.approvals[0].tripId, trip.id);
    const set = await read(await digestRoute.PATCH(await req(ADMIN, "PATCH", { enabled: true, hour: 9, updatedAt: null })));
    assert.equal(set.status, 200, set.text);
    assert.equal((await read(await digestRoute.PATCH(await req(ADMIN, "PATCH", { hour: 25 })))).status, 400);

    assert.deepEqual((await timers.runApprovalTimers(morning)).digests, [], "before 09:00 South African time");
    const nine = new Date("2026-12-22T07:05:00Z");
    const sent = (await timers.runApprovalTimers(nine)).digests;
    assert.equal(sent.length, 1);
    assert.ok(sent[0].recipients.includes(approver));
    assert.ok(!sent[0].recipients.includes(OWNER), "nothing waits for the owner");
    const mail = digests().find((row) => row.recipientId === approver)!;
    assert.match(mail.subject, /decision/);
    assert.match(mail.text, /Tuesday 22 Dec 2026/);
    assert.match(mail.text, /R\u00A029\u00A0860\.00/);
    assert.doesNotMatch(mail.text, /\d{4}-\d{2}-\d{2}/);
    assert.doesNotMatch(mail.html, /approve\?|token=/i, "no one-click approval links");
    assert.equal(mail.tripId, "");
    const count = digests().length;
    assert.deepEqual((await timers.runApprovalTimers(new Date("2026-12-22T15:00:00Z"))).digests, [], "once a day");
    assert.equal(digests().length, count);
    assert.equal((await timers.runApprovalTimers(new Date("2026-12-23T07:05:00Z"))).digests.length, 1, "and again the next day");
    assert.equal(store.verifyAuditChain(), -1);
  });
});

describe("e-mail templates read right with real names and open the right page (X4)", () => {
  it("price check, price declined, tickets issued and the digest: greeting, names, dates, money, a working link", async () => {
    const SITE = "https://safiri.example.co.za";
    process.env.SAFIRI_PUBLIC_URL = `${SITE}/`;
    try {
      const { readFile } = await import("node:fs/promises");
      const app = await readFile(new URL("../components/safiri/App.tsx", import.meta.url), "utf8");
      // The single-page app's own routes: /#trip/<id> opens a trip, /#approvals the approval queue.
      assert.match(app, /hash\.startsWith\("trip\/"\)/);
      assert.match(app, /case "approvals":/);

      const { trip, approver } = await bookedTrip();
      required();
      await grantDesk();
      const users = store.db.state.users;
      const nameOf = (id: string) => { const u = users.find((c) => c.id === id)!; return `${u.firstName} ${u.lastName}`; };
      const firstOf = (id: string) => users.find((c) => c.id === id)!.firstName;
      const tripLink = `${SITE}/#trip/${encodeURIComponent(trip.id)}`;
      const outbox = () => store.db.state.notificationOutbox;
      const check = (row: { text: string; html: string; subject: string; recipientId: string }, link: string) => {
        assert.ok(row.text.startsWith(`Hello ${firstOf(row.recipientId)},`), row.text);
        assert.ok(row.text.includes(`Open in Safiri: ${link}`), row.text);
        assert.ok(row.html.includes(`<a href="${link.replace(/&/g, "&amp;")}">Open in Safiri</a>`), row.html);
        for (const bad of [/undefined|null|NaN|\[object/, /\d{4}-\d{2}-\d{2}/, /\/trips\//, /a colleague/]) {
          assert.doesNotMatch(row.subject, bad);
          assert.doesNotMatch(row.text, bad, `${bad} in ${row.text}`);
        }
      };
      const queue = await read(await deskTrips.GET(await req(DESK, "GET")));
      const items: any[] = queue.body.trips.find((row: any) => row.tripId === trip.id).items;
      const travellers = trip.travellerIds.length;

      let mark = outbox().length;
      const [first, ...rest] = items;
      assert.equal((await record(DESK, trip.id, first.legKey, { supplierReference: "REF-A1", paidAmount: first.approvedZar + 5000, paidCurrency: "ZAR" })).status, 200);
      const check1 = outbox().slice(mark).find((row) => (row.kind as string) === "price-review")!;
      check(check1, tripLink);
      assert.equal(check1.recipientId, approver);
      assert.match(check1.subject, new RegExp(`^Price check: \\w[\\w ]* for the trip to ${trip.destination} on \\d{1,2} \\w+ 2026$`));
      assert.ok(check1.text.includes(`${nameOf(DESK)} of the travel desk paid`), check1.text);
      assert.ok(check1.text.includes(travellers > 2 ? `${nameOf(trip.travellerIds[0])} and ${travellers - 1} others` : nameOf(trip.travellerIds[0])), check1.text);
      assert.match(check1.text, /R\u00A0[\d\u00A0]+\.\d\d more/);

      mark = outbox().length;
      assert.equal((await read(await deskPrice.POST(await req(approver, "POST", { decision: "decline", note: "Book the earlier flight." }), itemParams(trip.id, first.legKey)))).status, 200);
      const declined = outbox().slice(mark).find((row) => (row.kind as string) === "price-review-result")!;
      check(declined, tripLink);
      assert.equal(declined.recipientId, DESK);
      assert.ok(declined.text.includes(`${nameOf(approver)} declined the R`), declined.text);
      assert.ok(declined.text.includes('Their reason: "Book the earlier flight."'));

      // Issue every leg: tickets-issued to the owner and each traveller.
      assert.equal((await record(DESK, trip.id, first.legKey, { paidAmount: first.approvedZar, paidCurrency: "ZAR" }, first.kind === "flight" ? PNG() : undefined)).status, 200);
      for (const item of rest) assert.equal((await record(DESK, trip.id, item.legKey, { supplierReference: `REF-${item.kind}`, paidAmount: item.approvedZar, paidCurrency: "ZAR" }, item.kind === "flight" ? PNG() : undefined)).status, 200);
      mark = outbox().length;
      for (const item of items) assert.equal((await issue(DESK, trip.id, item.legKey)).status, 200);
      const issued = outbox().slice(mark).filter((row) => (row.kind as string) === "tickets-issued");
      assert.ok(issued.length >= 1);
      for (const row of issued) {
        check(row, tripLink);
        assert.match(row.text, /^• \w/m, "one line per booking");
        assert.match(row.text, /reference REF-/);
        assert.match(row.subject, trip.travellerIds.includes(row.recipientId) ? /^Your tickets for / : /^Tickets for the trip to .* are ready \(/);
      }

      // The digest: one link to the queue and one per waiting trip.
      const fixture = scenarios.find((scenario) => scenario.id === "03")!;
      const waiting = await store.db.tx(() => runner.startTrip(fixture.seedPrompt, { initiatorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip) as Partial<Trip> }));
      const digestApprover = waiting.approvalWorkflow!.steps.find((step) => step.key === "approve")!.actorId;
      assert.equal((await read(await digestRoute.PATCH(await req(ADMIN, "PATCH", { enabled: true, hour: 7 })))).status, 200);
      await timers.runApprovalTimers(new Date("2026-12-28T06:00:00Z"));
      const digest = outbox().find((row) => (row.kind as string) === "approval-digest" && row.recipientId === digestApprover)!;
      assert.ok(digest, "digest sent");
      check(digest, `${SITE}/#approvals`);
      assert.ok(digest.text.includes(`• ${nameOf(waiting.ownerId)} to ${waiting.destination}`), digest.text);
      assert.ok(digest.text.includes(`  ${SITE}/#trip/${encodeURIComponent(waiting.id)}`), "a link per waiting trip");
      const preview = await read(await digestRoute.GET(await req(ADMIN, "GET", undefined, `http://safiri.test/api?preview=${digestApprover}`)));
      assert.equal(preview.body.preview.approvals.find((a: any) => a.tripId === waiting.id).link, `${SITE}/#trip/${encodeURIComponent(waiting.id)}`);
      if (process.env.SAFIRI_PRINT_EMAILS) for (const row of [check1, declined, issued[0], digest]) console.log(`--- ${row.kind} → ${row.to}\nSubject: ${row.subject}\n\n${row.text}\n`);

      // Without SAFIRI_PUBLIC_URL there is no link, and the e-mail says where to look instead.
      delete process.env.SAFIRI_PUBLIC_URL;
      assert.equal((await read(await deskReopen.POST(await req(DESK, "POST", { reason: "Wrong reference." }), itemParams(trip.id, first.legKey)))).status, 200);
      mark = outbox().length;
      assert.equal((await issue(DESK, trip.id, first.legKey)).status, 200);
      for (const row of outbox().slice(mark)) {
        assert.doesNotMatch(row.text, /https?:\/\//);
        assert.match(row.text, /Open Safiri to see the details\.$/);
      }
    } finally {
      delete process.env.SAFIRI_PUBLIC_URL;
    }
  });
});

describe("who decides a price above the tolerance (round 12)", () => {
  it("a self-service trip goes up the line; never the owner, a traveller or the desk person; 409 no_approver when nobody is left", async () => {
    const { trip } = await bookedTrip();
    const fulfilment = await import("../lib/org/fulfilment");
    const owner = store.db.state.users.find((u) => u.id === trip.ownerId)!;
    // As the UI session's self-service trip: the owner confirmed it themself, nobody else approved.
    await store.db.tx(() => {
      const t = tripOf(trip.id);
      t.approvalWorkflow = { kind: "self", steps: [{ key: "self-confirm", actorId: owner.id, actorName: `${owner.firstName} ${owner.lastName}`, roleLabel: "Self-service" }] } as never;
      t.approvals = t.approvals.map((a) => ({ ...a, approverId: owner.id }));
    });
    const self = tripOf(trip.id);
    const onTrip = new Set([self.ownerId, ...self.travellerIds]);
    const decider = fulfilment.priceApproverFor(self)!;
    assert.ok(decider && !onTrip.has(decider), "not the owner nor a traveller");
    const expected = owner.managerId && !onTrip.has(owner.managerId) ? owner.managerId : ADMIN;
    assert.equal(decider, expected, "the owner's manager, else an administrator");
    assert.notEqual(fulfilment.priceApproverFor(self, decider), decider, "never the person who recorded the price");

    // Nobody left: the manager and every administrator are on the trip or recorded it.
    await store.db.tx(() => {
      for (const u of store.db.state.users) if (u.orgId === ORG && u.role === "admin" && u.id !== ADMIN) u.deactivatedAt = new Date().toISOString();
      const o = store.db.state.users.find((u) => u.id === owner.id)!;
      o.managerId = undefined;
    });
    assert.equal(fulfilment.priceApproverFor(tripOf(trip.id)), ADMIN);
    assert.equal(fulfilment.priceApproverFor(tripOf(trip.id), ADMIN), null, "the only administrator recorded it");
    required();
    await grantDesk();
    await store.db.tx(() => { store.db.state.users.find((u) => u.id === ADMIN)!.deactivatedAt = undefined; tripOf(trip.id).travellerIds.push(ADMIN); });
    const queue = await read(await deskTrips.GET(await req(DESK, "GET")));
    const item = queue.body.trips.find((row: any) => row.tripId === trip.id).items[0];
    const refused = await record(DESK, trip.id, item.legKey, { paidAmount: item.approvedZar + 5000, paidCurrency: "ZAR" });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.code, "no_approver");
    const within = await record(DESK, trip.id, item.legKey, { paidAmount: item.approvedZar, paidCurrency: "ZAR" });
    assert.equal(within.status, 200, "a price within the tolerance needs no decider");
  });
});

describe("what the desk needs to issue a real ticket (round 12, O1 and O3)", () => {
  it("identities only with the travel-desk permission, audited and masked; booking details per item; departed trips apart", async () => {
    process.env.SAFIRI_DATA_KEY = randomBytes(32).toString("base64");
    try {
      const deskTravellers = await import("../app/api/travel-desk/trips/[id]/travellers/route");
      const profile = await import("../lib/profile");
      const { trip } = await bookedTrip();
      required();
      const [first, second] = trip.travellerIds;
      await store.db.tx(() => {
        const user = store.db.state.users.find((u) => u.id === first)!;
        profile.applyProfilePatch(first, user, profile.parseProfilePatch({
          acceptNotice: profile.PROFILE_NOTICE.version,
          legalName: { givenNames: "Sipho Andile", surname: "Van Rooyen" },
          document: { type: "passport", country: "ZAF", expiresOn: "2031-04-30", number: "M00123456" },
          dateOfBirth: "1988-03-14", nationality: "ZAF", frequentFlyer: [{ airline: "SA", number: "VOY123456" }],
        }));
      });
      const call = async (userId: string) => read(await deskTravellers.GET(await req(userId, "GET"), tripParams(trip.id)));

      // Without the permission: refused, the administrator acting as the desk included; nothing audited.
      const audits = () => store.db.state.auditLog.filter((e) => e.action === "profile:read" && (e.payload as any).purpose === "travel-desk-ticketing");
      for (const who of [ADMIN, trip.ownerId, DESK]) assert.equal((await call(who)).status, 403, who);
      assert.equal((await call(OTHER_ADMIN)).status, 404);
      assert.equal(audits().length, 0);

      await grantDesk();
      const result = await call(DESK);
      assert.equal(result.status, 200, result.text);
      const full = result.body.travellers.find((t: any) => t.travellerId === first);
      assert.deepEqual(full.nameOnDocument, { givenNames: "Sipho Andile", surname: "Van Rooyen" });
      assert.equal(full.dateOfBirth, "1988-03-14");
      assert.deepEqual(full.document, { type: "passport", number: "M00123456", numberMasked: "•••• 3456", country: "ZAF", expiresOn: "2031-04-30", validForTrip: true });
      assert.equal(full.nationality, "ZAF");
      assert.deepEqual(full.loyalty, [{ airline: "SA", number: "VOY123456" }]);
      assert.equal(full.incomplete, false);
      const empty = result.body.travellers.find((t: any) => t.travellerId === second);
      assert.equal(empty.incomplete, true);
      assert.deepEqual(empty.missing, ["legal-name", "travel-document", "date-of-birth", "nationality"]);
      assert.equal(result.body.incomplete, true);

      // One audit entry per traveller; fields named, values never stored.
      assert.equal(audits().length, trip.travellerIds.length);
      const entry = audits().find((e) => e.subjectId === first)!;
      assert.equal(entry.actorId, DESK);
      assert.equal((entry.payload as any).documentNumber, "•••• 3456");
      assert.ok((entry.payload as any).fields.includes("document.number"));
      assert.doesNotMatch(JSON.stringify(store.db.state.auditLog), /M00123456|1988-03-14|VOY123456/);
      assert.equal(store.verifyAuditChain(), -1);

      // The trip view: booking details per item, identity flags for the desk only, nothing protected.
      const view = await read(await deskTrip.GET(await req(DESK, "GET"), tripParams(trip.id)));
      const flight = view.body.fulfilment.items.find((i: any) => i.kind === "flight");
      assert.equal(flight.details.flightNumber, "FA213 / FA216");
      assert.equal(flight.details.route, "JNB ⇄ CPT");
      assert.equal(flight.details.segments[0].departs, "07:25");
      assert.equal(flight.details.segments[1].date, trip.endDate.slice(0, 10));
      const hotel = view.body.fulfilment.items.find((i: any) => i.kind === "hotel");
      assert.equal(hotel.details.nights, 2);
      assert.equal(hotel.details.rooms, 3);
      assert.equal(hotel.details.checkIn, trip.startDate.slice(0, 10));
      assert.equal(view.body.fulfilment.identity.incompleteCount, trip.travellerIds.length - 1);
      assert.doesNotMatch(view.text, /M00123456|1988-03-14/);
      const ownerView = await read(await deskTrip.GET(await req(trip.ownerId, "GET"), tripParams(trip.id)));
      assert.equal(ownerView.body.fulfilment.identity, null, "owners and travellers do not see others' gaps");

      // O3: departure date and departed flag; counts leave departed trips out.
      const queue = await read(await deskTrips.GET(await req(DESK, "GET")));
      const row = queue.body.trips.find((r: any) => r.tripId === trip.id);
      assert.equal(row.departureDate, trip.startDate.slice(0, 10));
      assert.equal(typeof row.departed, "boolean");
      const departedNow = row.departed;
      const counts = queue.body.counts;
      const notDeparted = queue.body.trips.filter((r: any) => !r.departed);
      assert.equal(counts.toIssue, notDeparted.filter((r: any) => r.state === "to-issue").length);
      assert.equal(counts.departed, queue.body.trips.filter((r: any) => r.departed).length + (await read(await deskTrips.GET(await req(DESK, "GET", undefined, "http://safiri.test/api?state=issued")))).body.trips.filter((r: any) => r.departed).length);
      const upcoming = await read(await deskTrips.GET(await req(DESK, "GET", undefined, "http://safiri.test/api?when=upcoming")));
      assert.ok(upcoming.body.trips.every((r: any) => !r.departed));
      const gone = await read(await deskTrips.GET(await req(DESK, "GET", undefined, "http://safiri.test/api?when=departed")));
      assert.ok(gone.body.trips.every((r: any) => r.departed));
      assert.equal(gone.body.trips.some((r: any) => r.tripId === trip.id), departedNow);
      assert.equal((await read(await deskTrips.GET(await req(DESK, "GET", undefined, "http://safiri.test/api?when=soon")))).status, 400);
    } finally {
      delete process.env.SAFIRI_DATA_KEY;
    }
  });
});

describe("pilot readiness (round 12, O4)", () => {
  it("each line says what to do; read-only; turns ok as the settings are made", async () => {
    const readiness = await import("../app/api/admin/pilot-readiness/route");
    const testEmail = await import("../app/api/admin/pilot-readiness/test-email/route");
    const { mkdir, writeFile } = await import("node:fs/promises");
    const envKeys = ["SMTP_URL", "SMTP_FROM", "SMTP_PASSWORD", "SAFIRI_PUBLIC_URL", "SAFIRI_DATA_KEY", "SAFIRI_BACKUP_DIR"];
    const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    for (const k of envKeys) delete process.env[k];
    const backupDir = await mkdtemp(join(tmpdir(), "safiri-r12-backups-"));
    try {
      required();
      const look = async () => (await read(await readiness.GET(await req(ADMIN, "GET")))).body;
      const line = (body: any, id: string) => body.checks.find((c: any) => c.id === id);
      await as(ADMIN);
      const auditBefore = store.db.state.auditLog.length;
      let body = await look();
      assert.equal(store.db.state.auditLog.length, auditBefore, "reading writes nothing");
      assert.deepEqual(body.checks.map((c: any) => c.id), ["sign-in", "mail", "backups", "public-url", "data-key", "privacy-notice", "approvers", "base-city", "travel-desk"]);
      assert.equal(body.ready, false);
      for (const check of body.checks) {
        assert.ok(["ok", "warning", "action", "unknown"].includes(check.status), check.id);
        if (check.status !== "ok") assert.ok(typeof check.action === "string" && check.action.length > 10, `${check.id} says what to do`);
      }
      assert.equal(line(body, "mail").status, "action");
      assert.equal(line(body, "backups").status, "unknown");
      assert.equal(line(body, "public-url").status, "action");
      assert.equal(line(body, "data-key").status, "action");
      assert.equal(line(body, "travel-desk").status, "action");
      assert.equal(line(body, "sign-in").status, "warning", "passwords only: fine for a small pilot");

      // Make the settings.
      Object.assign(process.env, { SMTP_URL: "smtp://mailer@mail.example.co.za:587", SMTP_FROM: "Safiri <noreply@example.co.za>", SAFIRI_PUBLIC_URL: "https://safiri.example.co.za", SAFIRI_DATA_KEY: randomBytes(32).toString("base64"), SAFIRI_BACKUP_DIR: backupDir });
      body = await look();
      assert.equal(line(body, "mail").status, "action");
      assert.match(line(body, "mail").action, /test message/);
      assert.equal(line(body, "backups").status, "action", "the folder is empty");
      const sent = await read(await testEmail.POST(await req(ADMIN, "POST", {})));
      assert.equal(sent.status, 202, sent.text);
      const row = store.db.state.notificationOutbox.find((r) => (r.kind as string) === "test-email")!;
      assert.equal(row.recipientId, ADMIN);
      assert.match(row.text, /https:\/\/safiri\.example\.co\.za\/#admin-readiness/);
      assert.equal(line(await look(), "mail").status, "warning", "queued, not yet sent");
      await store.db.tx(() => { Object.assign(row, { status: "sent", transport: "smtp", sentAt: new Date().toISOString() }); }); // as the notification worker would
      assert.equal(line(await look(), "mail").status, "ok");
      for (const hoursAgo of [25, 1]) {
        const at = new Date(Date.now() - hoursAgo * 3_600_000);
        const dir = join(backupDir, `safiri-backup-${at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`);
        await mkdir(dir);
        await writeFile(join(dir, "manifest.json"), JSON.stringify({ createdAt: at.toISOString() }));
      }
      body = await look();
      assert.equal(line(body, "backups").status, "ok", line(body, "backups").detail);
      assert.equal(line(body, "public-url").status, "ok");
      assert.equal(line(body, "data-key").status, "ok");
      await grantDesk();
      assert.equal(line(await look(), "travel-desk").status, "ok");

      // Someone without an approver is named.
      const lonely = store.db.state.users.find((u) => u.orgId === ORG && u.role === "employee" && !u.deactivatedAt && u.id !== DESK)!;
      await store.db.tx(() => {
        lonely.managerId = undefined;
        const org = store.db.state.organizations.find((o) => o.id === ORG)!;
        if (org.approvalPolicy) org.approvalPolicy.noManagerApproverId = null;
      });
      const approvers = line(await look(), "approvers");
      assert.equal(approvers.status, "action");
      assert.ok(approvers.people.some((p: any) => p.id === lonely.id));
      assert.ok(approvers.count >= approvers.people.length);
    } finally {
      for (const k of envKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
      await rm(backupDir, { recursive: true, force: true });
    }
  });
});
