/**
 * A real claim under required sign-in: start-expense creates it empty (no
 * sample receipts), the employee fills it by manual entry, finance runs it
 * match → resolve → vat-batch → post-gl → done. Also: the empty claim, the
 * duplicate recheck on removal, names in queue items, and what the owner's
 * manager can see of a claim. Real route handlers, in-memory data, documents
 * in memory, network blocked.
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
let tripRoute: typeof import("../app/api/trips/[id]/route");
let exportRoute: typeof import("../app/api/trips/[id]/export/route");
let startExpenseRoute: typeof import("../app/api/trips/[id]/start-expense/route");
let expensesRoute: typeof import("../app/api/expenses/route");
let reviewRoute: typeof import("../app/api/expenses/review/route");
let respondRoute: typeof import("../app/api/expenses/respond/route");
let receiptsRoute: typeof import("../app/api/expenses/receipts/route");
let receiptRoute: typeof import("../app/api/expenses/receipts/[id]/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const OWNER = "USR-sipho";
const FINANCE = "USR-finance";
const MANAGER = "USR-tshabalala"; // Sipho's manager, who approves his bookings
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(32)]);

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_RECEIPT_FILE_DIR;
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Empty-claim tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  tripRoute = await import("../app/api/trips/[id]/route");
  exportRoute = await import("../app/api/trips/[id]/export/route");
  startExpenseRoute = await import("../app/api/trips/[id]/start-expense/route");
  expensesRoute = await import("../app/api/expenses/route");
  reviewRoute = await import("../app/api/expenses/review/route");
  respondRoute = await import("../app/api/expenses/respond/route");
  receiptsRoute = await import("../app/api/expenses/receipts/route");
  receiptRoute = await import("../app/api/expenses/receipts/[id]/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  for (const userId of [OWNER, FINANCE, MANAGER]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "empty-claim tests make no network requests");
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
  const user = store.db.state.users.find((candidate) => candidate.id === userId) as User;
  const response = await loginRoute.POST(request({ email: user.email, password: passwords.get(userId) }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  cookies.set(userId, cookie);
  return cookie;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const tripOf = (id: string) => store.db.state.trips.find((candidate) => candidate.id === id)!;
const receiptsOf = (tripId: string) => store.db.state.receipts.filter((receipt) => receipt.tripId === tripId);

async function withDemoSignIn<T>(fn: () => Promise<T>): Promise<T> {
  process.env.SAFIRI_AUTH_MODE = "demo";
  try { return await fn(); } finally { process.env.SAFIRI_AUTH_MODE = "required"; }
}

/** A finished, paid self-service booking of Sipho (scenario 01), made the demonstration way. */
async function paidBooking(): Promise<Trip> {
  return withDemoSignIn(async () => {
    const fixture = scenarios.find((scenario) => scenario.id === "01")!;
    const started = await read(await startRoute.POST(request({
      prompt: fixture.seedPrompt, actorId: OWNER, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip),
    })));
    assert.ok(started.status < 300, started.text);
    const id = (started.body.trip ?? started.body).id as string;
    for (const opKey of ["confirm-booking", "finish"]) {
      const response = await read(await advanceRoute.POST(request({ opKey, actorId: OWNER }), params(id)));
      assert.equal(response.status, 200, response.text);
    }
    assert.equal(tripOf(id).stage, "done");
    return tripOf(id);
  });
}

async function startClaim(): Promise<Trip> {
  const booking = await paidBooking();
  const result = await read(await startExpenseRoute.POST(request({}, { cookie: await as(OWNER) }), params(booking.id)));
  assert.equal(result.status, 200, result.text);
  return result.body.trip as Trip;
}

const advance = async (tripId: string, opKey: string, userId = FINANCE) =>
  read(await advanceRoute.POST(request({ opKey, expectedStage: tripOf(tripId).stage }, { cookie: await as(userId) }), params(tripId)));

function form(data: unknown, file?: File): Request {
  const body = new FormData();
  body.set("data", JSON.stringify(data));
  if (file) body.set("file", file);
  return new Request("http://safiri.test/api", { method: "POST", headers: { cookie: cookies.get(OWNER)! }, body });
}

/** Adds a receipt as the owner; with a document and a valid tax invoice unless told otherwise. */
async function add(tripId: string, fields: Record<string, unknown>, opts: { file?: boolean } = {}) {
  await as(OWNER);
  const data = {
    tripId, date: "2026-09-09", currency: "ZAR", category: "ground",
    invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: `INV-${randomBytes(3).toString("hex")}` },
    ...fields,
  };
  const result = await read(await receiptsRoute.POST(opts.file === false
    ? request(data, { cookie: cookies.get(OWNER) })
    : form(data, new File([PNG], "receipt.png", { type: "image/png" }))));
  assert.equal(result.status, 201, result.text);
  return result.body;
}

const remove = async (receiptId: string) =>
  read(await receiptRoute.DELETE(request(undefined, { cookie: await as(OWNER), method: "DELETE" }), params(receiptId)));

function assertOutputsGeneric(trip: Trip) {
  assert.ok(trip.stageOutputs?.length);
  for (const output of trip.stageOutputs) {
    assert.equal(output.contractOk, true, `${output.stage} satisfies its interactive contract`);
    assert.doesNotMatch(output.dsl, /7[ , ]?730|\b13 (sample )?receipts|Truth Coffee/, `${output.stage} does not describe the sample claim`);
  }
}

describe("start-expense under required sign-in", () => {
  it("creates an empty claim; the demonstration still gets the 13 samples", async () => {
    const claim = await startClaim();
    assert.equal(claim.pipeline, "expense");
    assert.equal(claim.stage, "match");
    assert.deepEqual(receiptsOf(claim.id), []);
    assert.equal(tripOf(claim.id).totalZar, 0);
    const listed = await read(await expensesRoute.GET(request(undefined, { cookie: await as(OWNER), url: `http://safiri.test/api/expenses?tripId=${claim.id}` })));
    assert.deepEqual(listed.body.queue.counts, { pending: 0, awaitingEmployee: 0, autoApproved: 0, handled: 0 });
    assertOutputsGeneric(tripOf(claim.id));

    const demoBooking = await paidBooking();
    const demoClaim = await withDemoSignIn(async () => (await read(await startExpenseRoute.POST(request({}), params(demoBooking.id)))).body.trip as Trip);
    assert.equal(receiptsOf(demoClaim.id).length, 13, "demonstration claims keep the sample receipts");
  });
});

describe("a claim filled by manual entry runs to the posted journal", () => {
  it("nothing flagged: passes resolve without decisions; totals and VAT come from the entered receipts", async () => {
    const claim = await startClaim();
    const taxi = await add(claim.id, { vendor: "Bolt · hotel → airport", amount: 230, vatZar: 30 });
    const hotel = await add(claim.id, { vendor: "Protea Hotel Sandton", category: "hotel", amount: 2300, vatZar: 300, date: "2026-09-08" });
    for (const added of [taxi, hotel]) assert.equal(added.item.state, "auto-approved", JSON.stringify(added.item.hits));
    assert.equal(tripOf(claim.id).totalZar, 2530);

    for (const opKey of ["review-flags", "flag-business", "post-gl", "finish-expense"]) {
      const result = await advance(claim.id, opKey);
      assert.equal(result.status, 200, `${opKey}: ${result.text}`);
    }
    const done = tripOf(claim.id);
    assert.equal(done.stage, "done");
    assert.equal(done.totalZar, 2530);
    const vat = store.db.state.vatInvoices.filter((invoice) => invoice.tripId === claim.id);
    assert.deepEqual(vat.map((invoice) => invoice.vatZar).sort((a, b) => a - b), [30, 300]);
    const vatOutput = (done.stageOutputs ?? []).find((output) => output.stage === "vat-batch")!;
    assert.match(vatOutput.dsl, /R 330[.,]00/, "the VAT stage reports the entered VAT");
    assert.ok(store.db.state.auditLog.some((entry) => entry.subjectId === claim.id && entry.action === "expense:posted"));
    assertOutputsGeneric(done);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("one flagged receipt waits for finance; rejecting it removes it from the total", async () => {
    const claim = await startClaim();
    await add(claim.id, { vendor: "Bolt · hotel → airport", amount: 230, vatZar: 30 });
    const minibar = await add(claim.id, { vendor: "Hotel minibar", category: "meals", amount: 180, vatZar: 23.48 });
    assert.equal(minibar.item.state, "pending");
    assert.equal(minibar.item.suggestedAction, "reject");
    assert.equal((await advance(claim.id, "review-flags")).status, 200);
    const blocked = await advance(claim.id, "flag-business");
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /1 receipt still need a decision/);
    const decided = await read(await reviewRoute.POST(request({ receiptId: minibar.receipt.id, action: "reject", note: "Personal." }, { cookie: await as(FINANCE) })));
    assert.equal(decided.status, 200, decided.text);
    for (const opKey of ["flag-business", "post-gl", "finish-expense"]) assert.equal((await advance(claim.id, opKey)).status, 200, opKey);
    assert.equal(tripOf(claim.id).stage, "done");
    assert.equal(tripOf(claim.id).totalZar, 230);
    assert.equal(store.db.state.vatInvoices.some((invoice) => invoice.receiptId === minibar.receipt.id), false);
    assertOutputsGeneric(tripOf(claim.id));
  });
});

describe("a claim with no receipts", () => {
  it("cannot reach the VAT batch: 409 naming the reason", async () => {
    const claim = await startClaim();
    const added = await add(claim.id, { vendor: "Bolt · hotel → airport", amount: 230, vatZar: 30 });
    assert.equal((await remove(added.receipt.id)).status, 200);
    assert.deepEqual(receiptsOf(claim.id), []);
    assert.equal(tripOf(claim.id).totalZar, 0);
    // The match → resolve step is not gated yet (see the GAP test below), so the refusal comes at resolve.
    if (tripOf(claim.id).stage === "match") await advance(claim.id, "review-flags");
    const blocked = await advance(claim.id, "flag-business");
    assert.equal(blocked.status, 409, blocked.text);
    assert.match(blocked.body.error, /this claim has no receipts/);
    assert.notEqual(tripOf(claim.id).stage, "vat-batch");
  });

  it("GAP: an empty claim cannot leave match", {
    skip: "Handed over (lib/pipeline/runner.ts, set-trip-stage, beside line 1155; outside this round's files): add `if (stage.key === \"match\" && targetStage === \"resolve\") assertClaimHasReceipts(trip);` and import assertClaimHasReceipts from ../expenses/queue.",
  }, async () => {
    const claim = await startClaim();
    const blocked = await advance(claim.id, "review-flags");
    assert.equal(blocked.status, 409, blocked.text);
    assert.match(blocked.body.error, /this claim has no receipts/);
    assert.equal(tripOf(claim.id).stage, "match");
  });
});

describe("queue upkeep", () => {
  it("removing a receipt re-checks the one flagged as its duplicate", async () => {
    const claim = await startClaim();
    const first = await add(claim.id, { vendor: "Uber · hotel → office", amount: 92, vatZar: 12 });
    const second = await add(claim.id, { vendor: "Uber · hotel → office", amount: 92, vatZar: 12 });
    assert.equal(second.item.state, "pending");
    assert.deepEqual(second.item.hits.map((hit: any) => hit.ruleId), ["duplicate"]);
    assert.equal(store.db.state.vatInvoices.some((invoice) => invoice.receiptId === second.receipt.id), false);

    const removed = await remove(first.receipt.id);
    assert.equal(removed.status, 200, removed.text);
    const after = store.db.state.receipts.find((receipt) => receipt.id === second.receipt.id)!;
    assert.equal(after.review?.state, "auto-approved");
    assert.match(after.review!.basis, /duplicate was removed/);
    assert.equal(store.db.state.vatInvoices.filter((invoice) => invoice.receiptId === second.receipt.id).length, 1, "its VAT is now claimed");
    const audit = store.db.state.auditLog.find((entry) => entry.action === "expense:receipt:remove" && entry.subjectId === first.receipt.id)!;
    assert.deepEqual((audit.payload as any).rechecked, [second.receipt.id]);
  });

  it("an item awaiting the employee keeps waiting when its duplicate is removed", async () => {
    const claim = await startClaim();
    const first = await add(claim.id, { vendor: "Uber · hotel → office", amount: 92, vatZar: 12 });
    const second = await add(claim.id, { vendor: "Uber · hotel → office", amount: 92, vatZar: 12 });
    await read(await reviewRoute.POST(request({ receiptId: second.receipt.id, action: "request-info", message: "Two identical rides?" }, { cookie: await as(FINANCE) })));
    await remove(first.receipt.id);
    const after = store.db.state.receipts.find((receipt) => receipt.id === second.receipt.id)!;
    assert.equal(after.review?.state, "awaiting-employee");
    assert.deepEqual(after.review?.hits, []);
  });

  it("queue items carry the names of the employee, who asked, who answered and who decided", async () => {
    const claim = await startClaim();
    const minibar = await add(claim.id, { vendor: "Hotel minibar", category: "meals", amount: 180, vatZar: 23.48 });
    const id = minibar.receipt.id;
    const ownerUser = store.db.state.users.find((user) => user.id === OWNER)!;
    const ownerName = `${ownerUser.firstName} ${ownerUser.lastName}`;
    assert.equal(minibar.item.ownerName, ownerName);
    await read(await reviewRoute.POST(request({ receiptId: id, action: "request-info", message: "What was this?" }, { cookie: await as(FINANCE) })));
    await read(await respondRoute.POST(request({ receiptId: id, message: "Water for the meeting." }, { cookie: await as(OWNER) })));
    const decided = await read(await reviewRoute.POST(request({ receiptId: id, action: "approve" }, { cookie: await as(FINANCE) })));
    const item = decided.body.item;
    const financeUser = store.db.state.users.find((user) => user.id === FINANCE)!;
    const financeName = `${financeUser.firstName} ${financeUser.lastName}`;
    assert.equal(item.ownerName, ownerName);
    assert.equal(item.infoRequest.requestedByName, financeName);
    assert.equal(item.infoRequest.response.byName, ownerName);
    assert.equal(item.decision.byName, financeName);
    assert.equal(item.source, "manual");
    assert.equal(item.hasFile, true);
  });
});

describe("what the owner's manager sees of a claim", () => {
  it("no receipt list, totals of receipts or VAT through the receipt routes", async () => {
    const claim = await startClaim();
    await add(claim.id, { vendor: "Hotel minibar", category: "meals", amount: 180, vatZar: 23.48 });
    const listed = await read(await expensesRoute.GET(request(undefined, { cookie: await as(MANAGER), url: `http://safiri.test/api/expenses?tripId=${claim.id}` })));
    assert.deepEqual(listed.body.receipts, []);
    assert.deepEqual(listed.body.vatInvoices, []);
  });

  it("GAP: the trip and export routes do not show a claim's receipts to the owner's manager", {
    skip: "Handed over (lib/auth/access.ts isApproverOf, the fallback `if (!trip.approvalWorkflow && orgUser(user, trip.ownerId)?.managerId === user.id) return true;`; outside this round's files): expense claims have no approvalWorkflow, so the owner's manager gets full access to the claim trip and GET /api/trips/{id} returns stage outputs naming flagged vendors and the claim total. Fix: skip that fallback when trip.pipeline === \"expense\".",
  }, async () => {
    const claim = await startClaim();
    await add(claim.id, { vendor: "Hotel minibar", category: "meals", amount: 180, vatZar: 23.48 });
    await advance(claim.id, "review-flags");
    const trip = await read(await tripRoute.GET(request(undefined, { cookie: await as(MANAGER) }), params(claim.id)));
    assert.ok(trip.status === 404 || !/minibar/i.test(trip.text), "the claim's receipts are not visible through the trip");
    const exported = await read(await exportRoute.GET(request(undefined, { cookie: await as(MANAGER) }), params(claim.id)));
    assert.ok(exported.status === 404 || !/minibar/i.test(exported.text));
  });
});
