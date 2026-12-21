/**
 * Expense exception queue and audit-rule settings, through the real route
 * handlers with sign-in required. In-memory store, network blocked,
 * passwords random per run.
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
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let expensesRoute: typeof import("../app/api/expenses/route");
let reviewRoute: typeof import("../app/api/expenses/review/route");
let queue: typeof import("../lib/expenses/queue");
let respondRoute: typeof import("../app/api/expenses/respond/route");
let resolveRoute: typeof import("../app/api/expenses/resolve/route");
let rulesRoute: typeof import("../app/api/admin/expense-rules/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-test";
const OTHER_ORG = "ORG-other";
const OTHER_USER = "USR-other-user";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Expense queue tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  expensesRoute = await import("../app/api/expenses/route");
  reviewRoute = await import("../app/api/expenses/review/route");
  queue = await import("../lib/expenses/queue");
  respondRoute = await import("../app/api/expenses/respond/route");
  resolveRoute = await import("../app/api/expenses/resolve/route");
  rulesRoute = await import("../app/api/admin/expense-rules/route");
});

function person(id: string, orgId: string, role: User["role"]): User {
  return {
    id, orgId, role, tier: 3, email: `${id.toLowerCase()}@example.test`, firstName: "Test", lastName: id,
    department: "Operations", costCentreId: orgId === ORG ? "CC-OPS-HR-2026" : "CC-OTHER",
  };
}

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  const state = store.db.state;
  state.users.push(person(ADMIN, ORG, "admin"));
  state.organizations.push({ id: OTHER_ORG, name: "Other Co", country: "KE" });
  state.users.push(person(OTHER_USER, OTHER_ORG, "employee"));
  for (const userId of [ADMIN, OTHER_USER, "USR-sipho", "USR-finance", "USR-tshabalala"]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "expense queue tests make no network requests");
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

async function read(response: Response): Promise<{ status: number; body: Record<string, any> }> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body };
}

const cookies = new Map<string, string>();
async function as(userId: string): Promise<string> {
  const user = store.db.state.users.find((candidate) => candidate.id === userId)!;
  const response = await loginRoute.POST(request({ email: user.email, password: passwords.get(userId) }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  cookies.set(userId, cookie);
  return cookie;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** The fixture claim, submitted by its owner (D4: only then does finance see it) unless `submit: false`. */
async function startExpenseClaim(opts: { submit?: boolean } = {}): Promise<Trip> {
  const trip = await createExpenseClaim();
  if (opts.submit === false) return trip;
  const submitted = await advance(trip, "review-flags", "USR-sipho");
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  return trip;
}

async function createExpenseClaim(): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === "06")!;
  // Sample receipts cannot be generated under required sign-in (that would be
  // a way to fabricate a claim), so the fixture claim is created the way the
  // demonstration does and everything after it runs under required sign-in.
  const authMode = process.env.SAFIRI_AUTH_MODE;
  process.env.SAFIRI_AUTH_MODE = "demo";
  try {
    const result = await read(await startRoute.POST(request({
      prompt: fixture.seedPrompt, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip), actorId: "USR-sipho",
    })));
    assert.ok(result.status < 300, JSON.stringify(result.body));
    return (result.body.trip ?? result.body) as Trip;
  } finally {
    if (authMode === undefined) delete process.env.SAFIRI_AUTH_MODE;
    else process.env.SAFIRI_AUTH_MODE = authMode;
  }
}

const advance = async (trip: Trip, opKey: string, userId: string) =>
  read(await advanceRoute.POST(request({ opKey, expectedStage: currentTrip(trip).stage }, { cookie: await as(userId) }), params(trip.id)));
const currentTrip = (trip: Trip) => store.db.state.trips.find((candidate) => candidate.id === trip.id)!;
const receiptOf = (trip: Trip, vendor: string) =>
  store.db.state.receipts.find((r) => r.tripId === trip.id && r.vendor === vendor)!;

const api = {
  queue: async (userId: string, tripId?: string) =>
    read(await expensesRoute.GET(request(undefined, { cookie: await as(userId), url: `http://safiri.test/api/expenses${tripId ? `?tripId=${tripId}` : ""}` }))),
  review: async (userId: string, body: Record<string, unknown>) => read(await reviewRoute.POST(request(body, { cookie: await as(userId) }))),
  respond: async (userId: string, body: Record<string, unknown>) => read(await respondRoute.POST(request(body, { cookie: await as(userId) }))),
  resolve: async (userId: string, body: Record<string, unknown>) => read(await resolveRoute.POST(request(body, { cookie: await as(userId) }))),
  rules: async (userId: string) => read(await rulesRoute.GET(request(undefined, { cookie: await as(userId) }))),
  setRules: async (userId: string, body: unknown) =>
    read(await rulesRoute.PATCH(request(body, { cookie: await as(userId), method: "PATCH" }))),
};

const vendors = (items: Array<{ vendor: string }>) => items.map((item) => item.vendor);

describe("expense exception queue", () => {
  it("groups the claim: rule hits wait for finance, the rest pass with a stated basis", async () => {
    const trip = await startExpenseClaim();
    const { status, body } = await api.queue("USR-finance", trip.id);
    assert.equal(status, 200);
    const { groups, counts } = body.queue;
    assert.deepEqual(vendors(groups.pending), ["Truth Coffee", "Uber · office → airport", "Spar groceries (snacks)"]);
    assert.deepEqual(counts, { pending: 3, awaitingEmployee: 0, autoApproved: 10, handled: 0 });
    const spar = groups.pending.find((item: any) => item.vendor === "Spar groceries (snacks)");
    assert.equal(spar.suggestedAction, "reject");
    assert.deepEqual(spar.hits.map((hit: any) => hit.ruleId), ["personal-keyword"]);
    // What is at stake and how long it has waited, in working hours (real clock).
    assert.equal(spar.amountAtStakeZar, receiptOf(trip, "Spar groceries (snacks)").amountZar);
    assert.equal(typeof spar.vatAtStakeZar, "number");
    assert.equal(typeof spar.openedAt, "string");
    assert.ok(spar.ageWorkingHours >= 0 && spar.ageWorkingHours < 1, String(spar.ageWorkingHours));
    for (const item of groups.autoApproved) assert.equal(item.ageWorkingHours, null, "no age once passed");
    const uber = groups.pending.find((item: any) => item.vendor === "Uber · office → airport");
    assert.deepEqual(uber.hits.map((hit: any) => hit.ruleId), ["duplicate"]);
    assert.equal(uber.suggestedAction, "request-info");
    for (const item of groups.autoApproved) {
      assert.match(item.basis, /^Passed automatically: none of the \d+ enabled rules \(expense-rules-v2\) matched\.$/);
      assert.deepEqual(item.hits, []);
    }
    // Queued receipts hold no VAT claim until decided.
    const claimed = new Set(store.db.state.vatInvoices.map((v) => v.receiptId));
    for (const item of groups.pending) assert.equal(claimed.has(item.receiptId), false);
    assert.ok(store.db.state.auditLog.some((e) => e.subjectId === trip.id && e.action === "expense:screened"));
  });

  it("request info → awaiting employee → employee answers → back to pending, rules evaluated again", async () => {
    const trip = await startExpenseClaim();
    // A receipt whose invoice lacks a valid supplier VAT number, queued for that reason.
    const coffee = receiptOf(trip, "Truth Coffee");
    const review = await api.review("USR-finance", { receiptId: coffee.id, action: "request-info", message: "Please upload the tax invoice with the supplier's VAT number." });
    assert.equal(review.status, 200, JSON.stringify(review.body));
    assert.equal(review.body.item.state, "awaiting-employee");
    let queue = (await api.queue("USR-finance", trip.id)).body.queue;
    assert.deepEqual(vendors(queue.groups.awaitingEmployee), ["Truth Coffee"]);
    assert.equal(queue.groups.awaitingEmployee[0].infoRequest.message, "Please upload the tax invoice with the supplier's VAT number.");

    coffee.invoice = { ...coffee.invoice!, supplierVatNumber: "12345" };
    const answer = await api.respond("USR-sipho", {
      receiptId: coffee.id, message: "Coffee with the FSCA reviewers; invoice attached.",
      description: "Client coffee", invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: "TC-0091" },
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.item.state, "pending");
    assert.equal(answer.body.item.infoRequest.response.message, "Coffee with the FSCA reviewers; invoice attached.");
    assert.equal(answer.body.item.hits.some((hit: any) => hit.ruleId === "tax-invoice"), false, "the supplied VAT number clears the tax-invoice rule");
    assert.equal((await api.respond("USR-sipho", { receiptId: coffee.id, message: "again" })).status, 409, "nothing is awaiting an answer now");
    queue = (await api.queue("USR-finance", trip.id)).body.queue;
    assert.ok(vendors(queue.groups.pending).includes("Truth Coffee"));
    const audit = store.db.state.auditLog.filter((e) => e.subjectId === coffee.id).map((e) => e.action);
    assert.ok(audit.includes("expense:review:request-info") && audit.includes("expense:review:employee-response"));
  });

  it("an employee answer that leaves a tax-invoice problem keeps the hit; approving then claims no VAT", async () => {
    const trip = await startExpenseClaim();
    const coffee = receiptOf(trip, "Truth Coffee");
    await api.review("USR-finance", { receiptId: coffee.id, action: "request-info", message: "Need the tax invoice." });
    const answer = await api.respond("USR-sipho", { receiptId: coffee.id, message: "Here it is.", invoice: { supplierVatNumber: "12345" } });
    assert.equal(answer.status, 200);
    assert.ok(answer.body.item.hits.some((hit: any) => hit.ruleId === "tax-invoice"));
    const approved = await api.review("USR-finance", { receiptId: coffee.id, action: "approve", note: "Business, but no input VAT." });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.item.state, "approved");
    assert.equal(approved.body.item.decision.vatClaimed, false);
    assert.equal(store.db.state.vatInvoices.some((v) => v.receiptId === coffee.id), false);
  });

  it("rejecting removes the receipt from the claim; approving claims its VAT", async () => {
    const trip = await startExpenseClaim();
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    const rejected = await api.review("USR-finance", { receiptId: spar.id, action: "reject" });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.tripTotalZar, 7730 - 198);
    assert.equal(spar.resolution, "personal");
    assert.equal((await api.review("USR-finance", { receiptId: spar.id, action: "approve" })).status, 409, "a decided item is closed");
    const uber = receiptOf(trip, "Uber · office → airport");
    assert.equal((await api.review("USR-finance", { receiptId: uber.id, action: "approve" })).body.item.decision.vatClaimed, false, "zero-VAT ride");
  });

  it("the resolve stage cannot continue while items are pending or awaiting the employee", async () => {
    const trip = await startExpenseClaim();
    let blocked = await advance(trip, "flag-business", "USR-finance");
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.match(blocked.body.error, /2 receipts still need a decision and 0 are waiting for the employee/);
    const uber = receiptOf(trip, "Uber · office → airport");
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    await api.review("USR-finance", { receiptId: uber.id, action: "request-info", message: "Two rides on one day: which trip was this?" });
    await api.review("USR-finance", { receiptId: spar.id, action: "reject" });
    blocked = await advance(trip, "flag-business", "USR-finance");
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /0 receipts still need a decision and 1 is waiting for the employee/);
    await api.respond("USR-sipho", { receiptId: uber.id, message: "Office to airport for the return flight." });
    await api.review("USR-finance", { receiptId: uber.id, action: "approve" });
    const done = await advance(trip, "flag-business", "USR-finance");
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(currentTrip(trip).stage, "vat-batch");
  });
});

describe("a claim reaches finance when it is submitted (D4)", () => {
  it("a draft is in no finance list or count and cannot be decided; once submitted it is, with its age from submission", async () => {
    const trip = await startExpenseClaim({ submit: false });
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    const financeView = await api.queue("USR-finance");
    assert.equal(financeView.body.receipts.some((r: any) => r.tripId === trip.id), false, "no draft receipt in finance's list");
    assert.deepEqual(financeView.body.queue.counts, { pending: 0, awaitingEmployee: 0, autoApproved: 0, handled: 0 });
    assert.equal((await api.queue(ADMIN)).body.receipts.some((r: any) => r.tripId === trip.id), false, "nor the administrator's");
    assert.equal((await api.review("USR-finance", { receiptId: spar.id, action: "reject" })).status, 404, "a draft receipt looks absent to finance");
    assert.equal((await api.resolve(ADMIN, { receiptId: spar.id, decision: "personal" })).status, 404);
    // The owner still sees and edits their draft; the queue (finance's view) stays empty for them too.
    const own = await api.queue("USR-sipho", trip.id);
    assert.equal(own.body.receipts.length, 13);
    assert.equal(own.body.queue.counts.pending, 0);

    const submittedAt = Date.now();
    assert.equal((await advance(trip, "review-flags", "USR-sipho")).status, 200);
    const after = (await api.queue("USR-finance", trip.id)).body;
    assert.equal(after.receipts.length, 13);
    assert.equal(after.queue.counts.pending, 3);
    const item = after.queue.groups.pending.find((entry: any) => entry.vendor === "Spar groceries (snacks)");
    assert.equal(item.claimSubmitted, true);
    assert.ok(Date.parse(item.claimSubmittedAt) >= submittedAt - 1000);
    assert.ok(Date.parse(item.openedAt) >= Date.parse(item.claimSubmittedAt), "finance's clock starts at submission");
    assert.equal((await api.review("USR-finance", { receiptId: spar.id, action: "reject" })).status, 200);
  });

  it("queue rules refuse a decision on a draft even when called directly", async () => {
    const trip = await startExpenseClaim({ submit: false });
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    await assert.rejects(store.db.tx(() => queue.decideReceipt(spar, "reject", "USR-finance")), (error: any) => error.code === "claim_not_submitted" && error.status === 409);
    await assert.rejects(store.db.tx(() => queue.requestInfo(spar, "What was this?", "USR-finance")), (error: any) => error.code === "claim_not_submitted");
  });
});

describe("expense queue permissions", () => {
  it("the owner cannot decide; finance cannot answer for the employee; outsiders see nothing", async () => {
    const trip = await startExpenseClaim();
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    assert.equal((await api.review("USR-sipho", { receiptId: spar.id, action: "approve" })).status, 403);
    assert.equal((await api.review("USR-tshabalala", { receiptId: spar.id, action: "approve" })).status, 404, "the owner's manager cannot even see the claim's receipts");
    await api.review("USR-finance", { receiptId: spar.id, action: "request-info", message: "What was this?" });
    assert.equal((await api.respond("USR-finance", { receiptId: spar.id, message: "Snacks." })).status, 403);
    assert.equal((await api.respond(OTHER_USER, { receiptId: spar.id, message: "Snacks." })).status, 404);
    assert.equal((await api.review(OTHER_USER, { receiptId: spar.id, action: "approve" })).status, 404);
    const outsiderQueue = await api.queue(OTHER_USER);
    assert.equal(outsiderQueue.status, 200);
    assert.equal(outsiderQueue.body.receipts.some((r: any) => r.tripId === trip.id), false);
  });

  it("finance cannot decide their own claim; an administrator can", async () => {
    const trip = await startExpenseClaim();
    currentTrip(trip).ownerId = "USR-finance";
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    assert.equal((await api.review("USR-finance", { receiptId: spar.id, action: "reject" })).status, 403);
    assert.equal((await api.review(ADMIN, { receiptId: spar.id, action: "reject" })).status, 200);
  });

  it("the owner cannot clear their own exceptions through the legacy resolve route or the stage choice", async () => {
    const trip = await startExpenseClaim({ submit: false });
    const coffee = receiptOf(trip, "Truth Coffee");
    assert.equal((await api.resolve("USR-sipho", { receiptId: coffee.id, decision: "business" })).status, 403);
    assert.equal((await advance(trip, "review-flags", "USR-sipho")).status, 200, "the owner may still open the review step");
    const choice = await advance(trip, "flag-business", "USR-sipho");
    assert.equal(choice.status, 403, JSON.stringify(choice.body));
    assert.equal(receiptOf(trip, "Truth Coffee").resolution, undefined);
    assert.equal((await api.resolve("USR-finance", { receiptId: coffee.id, decision: "business" })).status, 200);
    assert.equal(receiptOf(trip, "Truth Coffee").review?.state, "approved");
  });

  it("rejects malformed review and response bodies", async () => {
    const trip = await startExpenseClaim();
    const spar = receiptOf(trip, "Spar groceries (snacks)");
    const bad: Array<Record<string, unknown>> = [
      { receiptId: spar.id, action: "escalate" },
      { receiptId: spar.id, action: "request-info" },
      { receiptId: spar.id, action: "request-info", message: "x".repeat(1001) },
      { receiptId: spar.id, action: "approve", message: "use note" },
      { receiptId: spar.id, action: "approve", extra: true },
      { action: "approve" },
    ];
    for (const body of bad) assert.equal((await api.review("USR-finance", body)).status, 400, JSON.stringify(body));
    assert.equal((await api.review("USR-finance", { receiptId: "RCPT-missing", action: "approve" })).status, 404);
    await api.review("USR-finance", { receiptId: spar.id, action: "request-info", message: "What was this?" });
    for (const body of [
      { receiptId: spar.id },
      { receiptId: spar.id, message: "ok", invoice: { colour: "red" } },
      { receiptId: spar.id, message: "ok", receiptAttached: "yes" },
      { receiptId: spar.id, message: "ok", unknown: 1 },
    ]) assert.equal((await api.respond("USR-sipho", body)).status, 400, JSON.stringify(body));
  });
});

describe("expense rule settings", () => {
  it("an administrator reads the catalogue, including items awaiting finance confirmation", async () => {
    const { status, body } = await api.rules(ADMIN);
    assert.equal(status, 200);
    assert.equal(body.rules.length, 11);
    assert.ok(body.rules.every((rule: any) => rule.enabled === true && rule.defaults.enabled === true));
    const tax = body.rules.find((rule: any) => rule.id === "tax-invoice");
    assert.ok(tax.needsFinanceConfirmation.length > 0);
    assert.deepEqual(tax.params, { noInvoiceUpToZar: 50, fullInvoiceAboveZar: 5000 });
  });

  it("a disabled rule no longer hits new claims, and the change is audited", async () => {
    const patched = await api.setRules(ADMIN, { rules: { "personal-keyword": { enabled: false }, "daily-limit": { params: { mealsPerDayZar: 1400 } } } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.deepEqual(patched.body.changed.sort(), ["daily-limit", "personal-keyword"]);
    assert.equal(patched.body.rules.find((rule: any) => rule.id === "personal-keyword").enabled, false);
    const audit = store.db.state.auditLog.filter((e) => e.action === "admin:expense-rules:update");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actorId, ADMIN);
    const change = (audit[0].payload as any).changes;
    assert.deepEqual([change["personal-keyword"].from.enabled, change["personal-keyword"].to.enabled], [true, false]);
    assert.deepEqual([change["daily-limit"].from.params.mealsPerDayZar, change["daily-limit"].to.params.mealsPerDayZar], [1500, 1400]);

    const trip = await startExpenseClaim();
    const { body } = await api.queue("USR-finance", trip.id);
    assert.ok(vendors(body.queue.groups.autoApproved).includes("Spar groceries (snacks)"), "Spar now passes");
    assert.deepEqual(vendors(body.queue.groups.pending), ["Truth Coffee", "Uber · office → airport"]);
  });

  it("validates patches and refuses everyone but administrators", async () => {
    for (const body of [
      {},
      { rules: { "no-such-rule": { enabled: false } } },
      { rules: { "daily-limit": { params: { mealsPerDayZar: -1 } } } },
      { rules: { "daily-limit": { params: { unknown: 1 } } } },
      { rules: { "personal-keyword": { enabled: "no" } } },
      { rules: { "personal-keyword": { params: { keywords: "spa" } } } },
    ]) assert.equal((await api.setRules(ADMIN, body)).status, 400, JSON.stringify(body));
    assert.equal(store.db.state.auditLog.filter((e) => e.action === "admin:expense-rules:update").length, 0);
    for (const userId of ["USR-finance", "USR-sipho"]) {
      assert.equal((await api.rules(userId)).status, 403);
      assert.equal((await api.setRules(userId, { rules: { duplicate: { enabled: false } } })).status, 403);
    }
    process.env.SAFIRI_AUTH_MODE = "demo";
    assert.equal((await read(await rulesRoute.GET(request()))).status, 403, "no rule administration with demonstration sign-in");
  });
});
