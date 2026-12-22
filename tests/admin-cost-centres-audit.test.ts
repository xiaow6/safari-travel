/**
 * Round 9: cost centres and budgets (O4), the read-only audit trail (O4),
 * the employee's question following the rule (O5) and getting-started
 * progress from data (O6). Real route handlers, sign-in required, in-memory
 * data, documents in a temporary directory, network blocked.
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
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let started: typeof import("../lib/org/getting-started");
let auditView: typeof import("../lib/org/audit-view");
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let centresRoute: typeof import("../app/api/admin/cost-centres/route");
let centreRoute: typeof import("../app/api/admin/cost-centres/[id]/route");
let auditRoute: typeof import("../app/api/admin/audit/route");
let receiptsRoute: typeof import("../app/api/expenses/receipts/route");
let reviewRoute: typeof import("../app/api/expenses/review/route");
let respondRoute: typeof import("../app/api/expenses/respond/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
let fileDir: string;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-r9";
const OWNER = "USR-sipho";
const FINANCE = "USR-finance";
const OTHER_ORG = "ORG-other-r9";
const OTHER_ADMIN = "USR-other-admin-r9";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(64)]);

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  fileDir = await mkdtemp(join(tmpdir(), "safiri-r9-files-"));
  process.env.SAFIRI_RECEIPT_FILE_DIR = fileDir;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Round 9 admin tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  started = await import("../lib/org/getting-started");
  auditView = await import("../lib/org/audit-view");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  centresRoute = await import("../app/api/admin/cost-centres/route");
  centreRoute = await import("../app/api/admin/cost-centres/[id]/route");
  auditRoute = await import("../app/api/admin/audit/route");
  receiptsRoute = await import("../app/api/expenses/receipts/route");
  reviewRoute = await import("../app/api/expenses/review/route");
  respondRoute = await import("../app/api/expenses/respond/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  const state = store.db.state;
  const person = (id: string, orgId: string, role: User["role"]): User => ({
    id, orgId, role, tier: 3, email: `${id.toLowerCase()}@example.test`, firstName: "Test", lastName: id, department: "Operations",
    costCentreId: orgId === ORG ? "CC-OPS-HR-2026" : "CC-OTHER-R9",
  });
  state.users.push(person(ADMIN, ORG, "admin"));
  state.organizations.push({ id: OTHER_ORG, name: "Other Co", country: "KE" });
  state.users.push(person(OTHER_ADMIN, OTHER_ORG, "admin"));
  for (const userId of [ADMIN, OWNER, FINANCE, OTHER_ADMIN]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_RECEIPT_FILE_DIR;
  await rm(fileDir, { recursive: true, force: true });
  assert.equal(networkCalls, 0, "no network requests");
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
const submit = async (trip: Trip) => {
  const result = await read(await advanceRoute.POST(await req(OWNER, "POST", { opKey: "review-flags", expectedStage: "match" }), params(trip.id)));
  assert.equal(result.status, 200, result.text);
};

describe("cost centres and budgets", () => {
  it("the administrator lists, creates, edits and removes an unused cost centre; audited; stale edits refused", async () => {
    const listed = await read(await centresRoute.GET(await req(ADMIN, "GET")));
    assert.equal(listed.status, 200, listed.text);
    const existing = listed.body.costCentres.find((centre: any) => centre.id === "CC-OPS-HR-2026");
    assert.ok(existing, listed.text);
    assert.ok(existing.people > 0);
    assert.equal(existing.inUse.people > 0, true);
    assert.equal(typeof existing.remainingZarFy, "number");

    const created = await read(await centresRoute.POST(await req(ADMIN, "POST", { code: "mkt-cpt", name: "Marketing · Cape Town", budgetZarFy: 250000, ownerId: OWNER })));
    assert.equal(created.status, 201, created.text);
    const centre = created.body.costCentre;
    assert.equal(centre.code, "MKT-CPT");
    assert.equal(centre.ownerName.length > 0, true);
    assert.equal(centre.spentZarFy, 0);
    assert.equal(centre.utilisation, 0);

    const taken = await read(await centresRoute.POST(await req(ADMIN, "POST", { code: "MKT-CPT", budgetZarFy: 1 })));
    assert.equal(taken.status, 409);
    assert.equal(taken.body.code, "code_taken");

    const edited = await read(await centreRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: centre.updatedAt, budgetZarFy: 300000, name: null }), params(centre.id)));
    assert.equal(edited.status, 200, edited.text);
    assert.deepEqual(edited.body.changed.sort(), ["budgetZarFy", "name"]);
    const stale = await read(await centreRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: centre.updatedAt, budgetZarFy: 1 }), params(centre.id)));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "settings_changed");
    assert.equal(stale.body.current.budgetZarFy, 300000);

    const inUse = await read(await centreRoute.DELETE(await req(ADMIN, "DELETE"), params("CC-OPS-HR-2026")));
    assert.equal(inUse.status, 409);
    assert.equal(inUse.body.code, "cost_centre_in_use");
    assert.doesNotMatch(inUse.body.error, /\(s\)/);
    const removed = await read(await centreRoute.DELETE(await req(ADMIN, "DELETE"), params(centre.id)));
    assert.equal(removed.status, 200, removed.text);
    assert.equal(store.db.state.costCentres.some((candidate) => candidate.id === centre.id), false);
    const actions = store.db.state.auditLog.filter((entry) => entry.action.startsWith("admin:cost-centre:")).map((entry) => entry.action);
    assert.deepEqual(actions, ["admin:cost-centre:create", "admin:cost-centre:update", "admin:cost-centre:delete"]);
  });

  it("validates, keeps other organisations' cost centres out of reach, and refuses everyone but administrators", async () => {
    for (const body of [
      { code: "x", budgetZarFy: 1 }, { code: "OK-1", budgetZarFy: -1 }, { code: "OK-1", budgetZarFy: 1.234 },
      { code: "OK-1", budgetZarFy: 1, ownerId: "USR-nobody" }, { code: "OK-1", budgetZarFy: 1, ownerId: OTHER_ADMIN },
      { code: "OK-1", budgetZarFy: 1, fiscalYear: 1999 }, { code: "OK-1" }, { budgetZarFy: 1 }, { code: "OK-1", budgetZarFy: 1, spentZarFy: 0 },
    ]) {
      assert.equal((await read(await centresRoute.POST(await req(ADMIN, "POST", body)))).status, 400, JSON.stringify(body));
    }
    assert.equal((await read(await centreRoute.GET(await req(OTHER_ADMIN, "GET"), params("CC-OPS-HR-2026")))).status, 404);
    assert.equal((await read(await centreRoute.PATCH(await req(OTHER_ADMIN, "PATCH", { budgetZarFy: 1 }), params("CC-OPS-HR-2026")))).status, 404);
    assert.equal((await read(await centresRoute.GET(await req(FINANCE, "GET")))).status, 403);
    assert.equal((await read(await centresRoute.POST(await req(OWNER, "POST", { code: "MINE", budgetZarFy: 1 })))).status, 403);
  });
});

describe("audit trail", () => {
  it("organisation-scoped, newest first, filterable, and never shows protected values", async () => {
    // An entry of another organisation and one carrying a protected value.
    await store.db.tx(() => {
      store.appendAudit({ orgId: OTHER_ORG, actorId: OTHER_ADMIN, actorKind: "human", action: "admin:user:create", subjectKind: "user", subjectId: "USR-x", payload: {} });
      store.appendAudit({ orgId: ORG, actorId: ADMIN, actorKind: "human", action: "profile:update", subjectKind: "user", subjectId: OWNER, payload: { fields: ["document"], document: { number: "M1234567", envelope: "sfe1.k1.aaa.bbb.ccc" }, legalSurname: "Van Rooyen" } });
    });
    await read(await centresRoute.POST(await req(ADMIN, "POST", { code: "AUDIT-1", budgetZarFy: 10 })));

    const all = await read(await auditRoute.GET(await req(ADMIN, "GET")));
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.chainOk, true);
    assert.equal(all.body.entries[0].action, "admin:cost-centre:create", "newest first");
    assert.equal(all.body.entries[0].actorName, "Test USR-admin-r9");
    assert.equal(all.body.entries.some((entry: any) => entry.subjectId === "USR-x"), false, "no other organisation's entries");
    assert.doesNotMatch(all.text, /M1234567|sfe1\.|Van Rooyen/, "protected values never leave");
    const profile = all.body.entries.find((entry: any) => entry.action === "profile:update");
    assert.deepEqual(profile.payload, { fields: ["document"], document: { number: "[protected]", envelope: "[protected]" }, legalSurname: "[protected]" });
    assert.ok(all.body.actions.includes("admin:cost-centre:create"));

    const prefix = await read(await auditRoute.GET(await req(ADMIN, "GET", undefined, "http://safiri.test/api/admin/audit?action=admin:&pageSize=5")));
    assert.ok(prefix.body.entries.every((entry: any) => entry.action.startsWith("admin:")));
    const bySubject = await read(await auditRoute.GET(await req(ADMIN, "GET", undefined, `http://safiri.test/api/admin/audit?subjectId=${OWNER}&subjectKind=user`)));
    assert.ok(bySubject.body.entries.length >= 1);
    assert.ok(bySubject.body.entries.every((entry: any) => entry.subjectId === OWNER));
    const today = new Date().toISOString().slice(0, 10);
    const dated = await read(await auditRoute.GET(await req(ADMIN, "GET", undefined, `http://safiri.test/api/admin/audit?from=${today}&to=${today}&q=cost-centre`)));
    assert.equal(dated.body.total, 1);

    const finance = await read(await auditRoute.GET(await req(FINANCE, "GET")));
    assert.equal(finance.status, 200, "finance reads it too, as GET /api/audit");
    assert.equal((await read(await auditRoute.GET(await req(OWNER, "GET")))).status, 403);
    for (const query of ["pageSize=0", "pageSize=201", "from=yesterday", "from=2026-09-10&to=2026-09-01", "colour=red"]) {
      assert.equal((await read(await auditRoute.GET(await req(ADMIN, "GET", undefined, `http://safiri.test/api/admin/audit?${query}`)))).status, 400, query);
    }
    assert.equal(auditView.redact("sfe1.x.y"), "[protected]");
  });
});

describe("the employee's question follows the rule (O5)", () => {
  it("a receipt flagged only for a missing document asks for the document, and the answer can attach it", async () => {
    const claim = await openClaim();
    const added = await read(await receiptsRoute.POST(await req(OWNER, "POST", {
      tripId: claim.id, vendor: "Hotel parking", date: "2026-09-08", amount: 650, currency: "ZAR", category: "other", vatZar: 0, description: "Parking for the hire car.",
    })));
    assert.equal(added.status, 201, added.text);
    assert.deepEqual(added.body.item.hits.map((hit: any) => hit.ruleId), ["missing-receipt"]);
    const ask = added.body.item.employeeAsk;
    assert.match(ask.primary.question, /attach the receipt/i);
    assert.deepEqual(ask.primary.answers, ["attach", "explain"]);
    assert.doesNotMatch(JSON.stringify(ask), /business expense|missing-receipt|receiptAttached/i, "not the business/personal question; no rule ids or field names");
    assert.equal(added.body.receipt.employeeAsk.primary.question, ask.primary.question);

    await submit(claim);
    const asked = await read(await reviewRoute.POST(await req(FINANCE, "POST", { receiptId: added.body.receipt.id, action: "request-info", message: "Please attach the parking slip." })));
    assert.equal(asked.status, 200, asked.text);
    const form = new FormData();
    form.set("data", JSON.stringify({ receiptId: added.body.receipt.id, message: "Slip attached." }));
    form.set("file", new File([PNG], "parking.png", { type: "image/png" }));
    const answered = await read(await respondRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie: await as(OWNER) }, body: form })));
    assert.equal(answered.status, 200, answered.text);
    assert.equal(answered.body.item.state, "pending");
    assert.equal(answered.body.item.hasFile, true);
    assert.deepEqual(answered.body.item.hits, [], "the document clears the rule; finance still decides");
    const audit = store.db.state.auditLog.find((entry) => entry.action === "expense:review:employee-response" && entry.subjectId === added.body.receipt.id)!;
    assert.equal((audit.payload as any).file.contentType, "image/png");

    // A personal-looking receipt is the one that asks business or personal.
    const spar = store.db.state.receipts.find((receipt) => receipt.tripId === claim.id && receipt.vendor === "Spar groceries (snacks)")!;
    const { queueItem } = await import("../lib/expenses/queue");
    assert.equal(queueItem(spar).employeeAsk!.primary.question, "Was this a business expense?");
  });
});

describe("getting-started progress from data (O6)", () => {
  it("each role's steps say done, not done, or that data cannot tell", async () => {
    const admin = store.db.state.users.find((user) => user.id === ADMIN)!;
    const adminSteps = started.gettingStarted(admin);
    assert.deepEqual(adminSteps.steps.map((step) => step.id), ["people", "policy", "limits", "notify"]);
    assert.equal(adminSteps.steps.find((step) => step.id === "people")!.done, true);

    const director = started.gettingStarted(store.db.state.users.find((user) => user.id === OWNER)!);
    assert.deepEqual(director.steps.map((step) => step.id), ["queue", "decide", "plan"], "an approver's list");

    const employee = store.db.state.users.find((user) => user.orgId === ORG && user.role === "employee" && !user.deactivatedAt)!;
    const before = started.gettingStarted(employee);
    assert.deepEqual(before.steps.map((step) => step.id), ["plan", "follow", "reconcile", "answer"]);
    assert.equal(before.steps.find((step) => step.id === "reconcile")!.done, store.db.state.trips.some((trip) => trip.ownerId === employee.id && trip.pipeline === "expense"));
    const claim = await openClaim();
    await store.db.tx(() => { store.db.state.trips.push({ ...structuredClone(claim), id: "TRIP-r9-employee-claim", ownerId: employee.id }); });
    const afterClaim = started.gettingStarted(employee);
    assert.equal(afterClaim.steps.find((step) => step.id === "reconcile")!.done, true);
    assert.match(afterClaim.steps.find((step) => step.id === "reconcile")!.evidence!, /^\d+ expense claims?$/);

    const finance = started.gettingStarted(store.db.state.users.find((user) => user.id === FINANCE)!);
    assert.equal(finance.steps.find((step) => step.id === "reports")!.done, null, "data cannot tell whether reports were looked at");
    assert.ok(finance.derivable < finance.steps.length);
  });
});

describe("cost centre spend agrees with Reports (X1)", () => {
  it("settled payments less refunds of the trips charged to it, over the financial year the organisation sets", async () => {
    const runner = await import("../lib/pipeline/runner");
    const reports = await import("../lib/reports/summary");
    const organisationRoute = await import("../app/api/admin/organisation/route");
    // Scenario 03 booked and paid (demonstration sign-in builds it, as the presentation would).
    process.env.SAFIRI_AUTH_MODE = "demo";
    const fixture = scenarios.find((scenario) => scenario.id === "03")!;
    const trip = await store.db.tx(() => runner.startTrip(fixture.seedPrompt, { initiatorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip) as Partial<Trip> }));
    const approved = await advanceRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opKey: "approve", expectedStage: "approve" }) }), params(trip.id));
    assert.equal(approved.status, 200, await approved.clone().text());
    process.env.SAFIRI_AUTH_MODE = "required";
    const paid = store.db.state.trips.find((candidate) => candidate.id === trip.id)!;
    assert.ok(paid.paymentRecord, "paid");
    const centreId = paid.costCentreId;
    const settledMonth = reports.saMonth(paid.paymentRecord!.settledAt)!;
    const year = Number(settledMonth.slice(0, 4));
    await store.db.tx(() => { store.db.state.costCentres.find((centre) => centre.id === centreId)!.fiscalYear = year; });

    const listed = await read(await centresRoute.GET(await req(ADMIN, "GET")));
    const centre = listed.body.costCentres.find((row: any) => row.id === centreId);
    assert.ok(centre, listed.text);
    assert.deepEqual(centre.financialYear, { from: `${year}-01`, to: `${year}-12`, startMonth: 1, label: `January – December ${year}` });
    const summary = reports.buildSummary(store.db.state, ORG, reports.makePeriod(`${year}-01`, `${year}-12`) as never);
    const row = summary.spend.byCostCentre.find((split) => split.key === centreId);
    assert.ok(row, "Reports has the cost centre");
    assert.equal(centre.spentZarFy, row.amountZar, "the same figure as the Reports row for the same months");
    assert.equal(centre.spentZarFy, paid.paymentRecord!.chargedZar);
    assert.ok(centre.spentTripCount >= 1);
    // Remaining also leaves out approved trips not yet paid (round 11 Y1, lib/policy/budget.ts).
    assert.equal(typeof centre.committedZarFy, "number");
    assert.equal(centre.remainingZarFy, Math.round((centre.budgetZarFy - centre.spentZarFy - centre.committedZarFy) * 100) / 100);
    const total = listed.body.costCentres.reduce((sum: number, row: any) => sum + (row.fiscalYear === year ? row.spentZarFy : 0), 0);
    const inYear = summary.spend.byCostCentre.filter((split) => listed.body.costCentres.some((c: any) => c.id === split.key && c.fiscalYear === year)).reduce((sum, split) => sum + split.amountZar, 0);
    assert.equal(Math.round(total * 100), Math.round(inYear * 100));

    // A refund lowers it, as in Reports (net = gross − refunded).
    await store.db.tx(() => {
      paid.paymentRecord!.adjustments = [{ kind: "refund", amountZar: 1000, settledAt: paid.paymentRecord!.settledAt, changeRequestId: "CHG-x9", reference: "RFD-x9" } as never];
      paid.paymentRecord!.chargedZar -= 1000;
    });
    const after = (await read(await centresRoute.GET(await req(ADMIN, "GET")))).body.costCentres.find((r: any) => r.id === centreId);
    assert.equal(after.spentZarFy, centre.spentZarFy - 1000);

    // The financial year is the organisation's setting, named by the year it ends: starting it in the
    // payment's month puts that payment in the next financial year, so this year's spend is 0.
    const org = await read(await organisationRoute.GET(await req(ADMIN, "GET")));
    assert.equal(org.body.organization.financialYearStartMonth, 1);
    const nextMonth = Number(settledMonth.slice(5, 7));
    if (nextMonth > 1) {
      const set = await read(await organisationRoute.PATCH(await req(ADMIN, "PATCH", { updatedAt: org.body.organization.updatedAt, financialYearStartMonth: nextMonth })));
      assert.equal(set.status, 200, set.text);
      assert.deepEqual(set.body.changed, ["financialYearStartMonth"]);
      const moved = (await read(await centresRoute.GET(await req(ADMIN, "GET")))).body.costCentres.find((r: any) => r.id === centreId);
      assert.equal(moved.spentZarFy, 0, `financial year ${year} now ends before the payment's month`);
      assert.match(moved.financialYear.label, new RegExp(`${year - 1} – .* ${year}$`));
      assert.equal(moved.financialYear.startMonth, nextMonth);
    }
    assert.equal((await read(await organisationRoute.PATCH(await req(ADMIN, "PATCH", { financialYearStartMonth: 13 })))).status, 400);
  });
});
