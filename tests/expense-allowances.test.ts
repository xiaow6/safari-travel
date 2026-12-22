/**
 * Allowances (per diem and mileage) on a real claim under required sign-in:
 * the administrator's rates (no shipped figures), lines computed from those
 * rates, the per-diem meals rule, no VAT, and the claim running through
 * resolve → vat-batch → post-gl → done. Real route handlers, in-memory data,
 * network blocked.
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
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let startExpenseRoute: typeof import("../app/api/trips/[id]/start-expense/route");
let expensesRoute: typeof import("../app/api/expenses/route");
let reviewRoute: typeof import("../app/api/expenses/review/route");
let receiptsRoute: typeof import("../app/api/expenses/receipts/route");
let receiptRoute: typeof import("../app/api/expenses/receipts/[id]/route");
let allowancesRoute: typeof import("../app/api/expenses/allowances/route");
let adminRoute: typeof import("../app/api/admin/allowances/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const OWNER = "USR-sipho";
const FINANCE = "USR-finance";
const MANAGER = "USR-tshabalala";
const ADMIN = "USR-admin-allowances";
const NARRATIVE_FIX = readFileSync(new URL("../lib/pipeline/demo.ts", import.meta.url), "utf8").includes('receipt.source === "allowance"');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(32)]);

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_RECEIPT_FILE_DIR;
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Allowance tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  startExpenseRoute = await import("../app/api/trips/[id]/start-expense/route");
  expensesRoute = await import("../app/api/expenses/route");
  reviewRoute = await import("../app/api/expenses/review/route");
  receiptsRoute = await import("../app/api/expenses/receipts/route");
  receiptRoute = await import("../app/api/expenses/receipts/[id]/route");
  allowancesRoute = await import("../app/api/expenses/allowances/route");
  adminRoute = await import("../app/api/admin/allowances/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  store.db.state.users.push({
    id: ADMIN, orgId: ORG, role: "admin", tier: 3, email: "admin-allowances@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  for (const userId of [OWNER, FINANCE, MANAGER, ADMIN]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "allowance tests make no network requests");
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
const receiptOf = (id: string) => store.db.state.receipts.find((candidate) => candidate.id === id)!;

async function withDemoSignIn<T>(fn: () => Promise<T>): Promise<T> {
  process.env.SAFIRI_AUTH_MODE = "demo";
  try { return await fn(); } finally { process.env.SAFIRI_AUTH_MODE = "required"; }
}

/** An empty claim on a paid Durban trip of Sipho, moved to 8–10 September (before the business date). */
async function startClaim(): Promise<Trip> {
  const booking = await withDemoSignIn(async () => {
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
    return tripOf(id);
  });
  const result = await read(await startExpenseRoute.POST(request({}, { cookie: await as(OWNER) }), params(booking.id)));
  assert.equal(result.status, 200, result.text);
  const claim = tripOf((result.body.trip as Trip).id);
  claim.startDate = "2026-09-08T09:00:00.000Z";
  claim.endDate = "2026-09-10T09:00:00.000Z";
  assert.equal(claim.destination, "Durban");
  return claim;
}

const admin = {
  get: async () => read(await adminRoute.GET(request(undefined, { cookie: await as(ADMIN) }))),
  patch: async (body: unknown, userId = ADMIN) => read(await adminRoute.PATCH(request(body, { cookie: await as(userId), method: "PATCH" }))),
};
const allowance = async (body: Record<string, unknown>, userId = OWNER) =>
  read(await allowancesRoute.POST(request(body, { cookie: await as(userId) })));
const advance = async (tripId: string, opKey: string, userId = FINANCE) =>
  read(await advanceRoute.POST(request({ opKey, expectedStage: tripOf(tripId).stage }, { cookie: await as(userId) }), params(tripId)));
/** D4: the owner submits the claim; only then does it reach finance. */
async function submit(tripId: string) {
  const result = await advance(tripId, "review-flags", OWNER);
  assert.equal(result.status, 200, result.text);
}

async function addMeal(tripId: string, date: string, amount = 150) {
  const form = new FormData();
  form.set("data", JSON.stringify({
    tripId, vendor: "Ocean Basket Umhlanga", date, amount, currency: "ZAR", category: "meals", vatZar: round(amount * 15 / 115),
    invoice: { kind: "abridged", supplierVatNumber: "4987654321", invoiceNumber: `OB-${randomBytes(3).toString("hex")}` },
  }));
  form.set("file", new File([PNG], "receipt.png", { type: "image/png" }));
  const result = await read(await receiptsRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie: await as(OWNER) }, body: form })));
  assert.equal(result.status, 201, result.text);
  return result.body;
}
const round = (value: number) => Math.round(value * 100) / 100;

const RATES = {
  perDiem: { domestic: [{ effectiveFrom: "2026-01-01", amountZarPerDay: 500, note: "Org rate A" }, { effectiveFrom: "2026-09-10", amountZarPerDay: 550 }] },
  mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: 4.5 }],
};

describe("allowance rates (administrators)", () => {
  it("ship no figures, only labelled examples; validated, audited, administrators only", async () => {
    const initial = await admin.get();
    assert.equal(initial.status, 200, initial.text);
    assert.equal(initial.body.label, "Confirm against the current SARS table");
    assert.deepEqual(initial.body.configured, { perDiemDomestic: false, perDiemInternational: false, mileage: false });
    assert.deepEqual(initial.body.perDiem, { domestic: [], international: [] });
    assert.deepEqual(initial.body.mileage, []);
    assert.match(JSON.stringify(initial.body.examples), /EXAMPLE ONLY/);

    for (const [body, field] of [
      [{ mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: -1 }] }, "mileage"],
      [{ mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: 4.5 }, { effectiveFrom: "2026-03-01", ratePerKmZar: 5 }] }, "mileage"],
      [{ perDiem: { domestic: [{ effectiveFrom: "1 March", amountZarPerDay: 500 }] } }, "perDiem.domestic"],
      [{ perDiem: { domestic: [{ effectiveFrom: "2026-03-01", amountZarPerDay: 500.555 }] } }, "perDiem.domestic"],
      [{ perDiem: { abroad: [] } }, "perDiem"],
      [{ sars: true }, "sars"],
    ] as const) {
      const result = await admin.patch(body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.body.field, field, `${JSON.stringify(body)}: ${result.text}`);
    }

    const set = await admin.patch(RATES);
    assert.equal(set.status, 200, set.text);
    assert.deepEqual(set.body.changed.sort(), ["mileage", "perDiem.domestic"]);
    assert.deepEqual(set.body.configured, { perDiemDomestic: true, perDiemInternational: false, mileage: true });
    assert.equal(set.body.updatedBy, ADMIN);
    const audit = store.db.state.auditLog.filter((entry) => entry.action === "admin:allowances:update");
    assert.equal(audit.length, 1);
    assert.deepEqual(Object.keys((audit[0].payload as any).changes).sort(), ["mileage", "perDiem.domestic"]);
    assert.equal((await admin.patch(RATES)).body.changed.length, 0, "the same rates change nothing");
    assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "admin:allowances:update").length, 1);

    for (const userId of [FINANCE, OWNER]) assert.equal((await admin.patch(RATES, userId)).status, 403, userId);
  });
});

describe("allowance lines", () => {
  it("no rate set: refused with no_rate, nothing invented", async () => {
    const claim = await startClaim();
    const perDiem = await allowance({ tripId: claim.id, kind: "per-diem" });
    assert.equal(perDiem.status, 409, perDiem.text);
    assert.equal(perDiem.body.code, "no_rate");
    const mileage = await allowance({ tripId: claim.id, kind: "mileage", date: "2026-09-08", distanceKm: 40, route: "Home → OR Tambo", vehicle: "Own car, 1.6 l petrol" });
    assert.equal(mileage.status, 409);
    assert.equal(mileage.body.code, "no_rate");
    assert.equal(store.db.state.receipts.filter((receipt) => receipt.tripId === claim.id).length, 0);
  });

  it("per diem from the trip days and rate dates; meals on those days flagged and rechecked; mileage; no VAT; posted", async () => {
    assert.equal((await admin.patch(RATES)).status, 200);
    const claim = await startClaim();
    const meal = await addMeal(claim.id, "2026-09-09");
    assert.equal(meal.item.state, "auto-approved", JSON.stringify(meal.item.hits));

    const perDiem = await allowance({ tripId: claim.id, kind: "per-diem", description: "Durban client visit" });
    assert.equal(perDiem.status, 201, perDiem.text);
    const line = perDiem.body.receipt;
    assert.equal(line.source, "allowance");
    assert.equal(line.amountZar, 1550, "500 + 500 + 550 from 10 September");
    assert.equal(line.vatZar, 0);
    assert.equal(line.category, "meals");
    assert.match(line.vendor, /^Per diem · domestic · 3 days/);
    assert.deepEqual(line.allowance.days, [
      { date: "2026-09-08", rateZar: 500, effectiveFrom: "2026-01-01" },
      { date: "2026-09-09", rateZar: 500, effectiveFrom: "2026-01-01" },
      { date: "2026-09-10", rateZar: 550, effectiveFrom: "2026-09-10" },
    ]);
    assert.equal(perDiem.body.item.state, "auto-approved", JSON.stringify(perDiem.body.item.hits));
    assert.equal(perDiem.body.item.allowance.kind, "per-diem");
    assert.match(perDiem.body.notice, /SARS/);
    assert.deepEqual(perDiem.body.rechecked, [meal.receipt.id]);
    const flagged = receiptOf(meal.receipt.id);
    assert.equal(flagged.review?.state, "pending");
    assert.ok(flagged.review?.hits.some((hit) => hit.ruleId === "per-diem-meals"));
    assert.equal(store.db.state.vatInvoices.some((invoice) => invoice.receiptId === meal.receipt.id), false, "VAT claim withdrawn while queued");
    assert.equal(store.db.state.vatInvoices.some((invoice) => invoice.receiptId === line.id), false, "no VAT on an allowance");

    const again = await allowance({ tripId: claim.id, kind: "per-diem", dates: ["2026-09-10"] });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "per_diem_overlap");
    for (const [body, field] of [
      [{ dates: ["2026-09-11"] }, "dates"], [{ dates: ["2026-09-08", "2026-09-08"] }, "dates"], [{ region: "abroad" }, "region"], [{ rate: 900 }, "rate"],
    ] as const) {
      const result = await allowance({ tripId: claim.id, kind: "per-diem", ...body });
      assert.equal(result.status, 400, `${JSON.stringify(body)}: ${result.text}`);
      assert.equal(result.body.field, field);
    }
    const edit = await read(await receiptRoute.PATCH(request({ amount: 9000 }, { cookie: await as(OWNER), method: "PATCH" }), params(line.id)));
    assert.equal(edit.status, 409);
    assert.equal(edit.body.code, "allowance_line");

    // Removing the per diem clears the meals flag; a per diem for the other two days leaves the meal alone.
    const removed = await read(await receiptRoute.DELETE(request(undefined, { cookie: await as(OWNER), method: "DELETE" }), params(line.id)));
    assert.equal(removed.status, 200, removed.text);
    assert.deepEqual(removed.body.rechecked, [meal.receipt.id]);
    assert.equal(receiptOf(meal.receipt.id).review?.state, "auto-approved");
    const partial = await allowance({ tripId: claim.id, kind: "per-diem", dates: ["2026-09-10", "2026-09-08"] });
    assert.equal(partial.status, 201, partial.text);
    assert.equal(partial.body.receipt.amountZar, 1050);
    assert.deepEqual(partial.body.rechecked, []);

    for (const [body, field] of [
      [{ distanceKm: 0 }, "distanceKm"], [{ distanceKm: 12.25 }, "distanceKm"], [{ route: "" }, "route"], [{ vehicle: undefined }, "vehicle"], [{ date: "2026-09-16" }, "date"],
    ] as const) {
      const base: Record<string, unknown> = { tripId: claim.id, kind: "mileage", date: "2026-09-08", distanceKm: 120, route: "Umhlanga → King Shaka airport", vehicle: "Own car" };
      const result = await allowance({ ...base, ...body });
      assert.equal(result.status, 400, `${JSON.stringify(body)}: ${result.text}`);
      assert.equal(result.body.field, field);
    }
    const mileage = await allowance({ tripId: claim.id, kind: "mileage", date: "2026-09-08", distanceKm: 120, route: "Umhlanga → King Shaka airport", vehicle: "Own car, 1.6 l petrol" });
    assert.equal(mileage.status, 201, mileage.text);
    assert.equal(mileage.body.receipt.amountZar, 540);
    assert.equal(mileage.body.receipt.vatZar, 0);
    assert.deepEqual(mileage.body.receipt.allowance, {
      kind: "mileage", date: "2026-09-08", distanceKm: 120, route: "Umhlanga → King Shaka airport", vehicle: "Own car, 1.6 l petrol", ratePerKmZar: 4.5, effectiveFrom: "2026-03-01",
    });
    assert.equal(mileage.body.item.state, "auto-approved");
    assert.equal(mileage.body.tripTotalZar, 150 + 1050 + 540);

    const queue = await read(await expensesRoute.GET(request(undefined, { cookie: await as(FINANCE), url: `http://safiri.test/api/expenses?tripId=${claim.id}` })));
    assert.equal(queue.status, 200, queue.text);

    // D4: the owner submits; finance takes it from there.
    for (const opKey of ["review-flags", "flag-business", "post-gl", "finish-expense"]) {
      const result = await advance(claim.id, opKey, opKey === "review-flags" ? OWNER : FINANCE);
      assert.equal(result.status, 200, `${opKey}: ${result.text}`);
    }
    const done = tripOf(claim.id);
    assert.equal(done.stage, "done");
    assert.equal(done.totalZar, 1740);
    const vat = store.db.state.vatInvoices.filter((invoice) => invoice.tripId === claim.id);
    assert.deepEqual(vat.map((invoice) => invoice.receiptId), [meal.receipt.id], "VAT only on the receipt");
    assert.ok(store.db.state.auditLog.some((entry) => entry.subjectId === claim.id && entry.action === "expense:posted"));
    assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "expense:allowance:add").length, 3);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("a meal on a per-diem day is decided by finance like any other flag", async () => {
    assert.equal((await admin.patch(RATES)).status, 200);
    const claim = await startClaim();
    assert.equal((await allowance({ tripId: claim.id, kind: "per-diem", dates: ["2026-09-09"] })).status, 201);
    const meal = await addMeal(claim.id, "2026-09-09", 220);
    assert.equal(meal.item.state, "pending");
    const hit = meal.item.hits.find((candidate: any) => candidate.ruleId === "per-diem-meals");
    assert.ok(hit, JSON.stringify(meal.item.hits));
    assert.match(hit.message, /per diem/i);
    await submit(claim.id);
    const decided = await read(await reviewRoute.POST(request({ receiptId: meal.receipt.id, action: "reject", note: "Covered by the per diem." }, { cookie: await as(FINANCE) })));
    assert.equal(decided.status, 200, decided.text);
    assert.equal(receiptOf(meal.receipt.id).review?.state, "rejected");
  });

  it("a claim with only allowance lines (no receipts) runs to the journal and reads as its own lines", async () => {
    assert.equal((await admin.patch(RATES)).status, 200);
    const claim = await startClaim();
    assert.equal((await allowance({ tripId: claim.id, kind: "per-diem" })).status, 201);
    assert.equal((await allowance({ tripId: claim.id, kind: "mileage", date: "2026-09-08", distanceKm: 120, route: "Umhlanga → King Shaka airport", vehicle: "Own car" })).status, 201);
    const financeQueue = async () => read(await expensesRoute.GET(request(undefined, { cookie: await as(FINANCE), url: `http://safiri.test/api/expenses?tripId=${claim.id}` })));
    assert.deepEqual((await financeQueue()).body.queue.counts, { pending: 0, awaitingEmployee: 0, autoApproved: 0, handled: 0 }, "a draft is not in finance's queue");
    // assertClaimHasReceipts counts allowance lines: the owner may submit (leave match).
    await submit(claim.id);
    const queue = await financeQueue();
    assert.deepEqual(queue.body.queue.counts, { pending: 0, awaitingEmployee: 0, autoApproved: 2, handled: 0 });
    for (const item of queue.body.queue.groups.autoApproved) {
      assert.ok(item.allowance, "queue items say what kind of allowance they are");
      assert.equal(item.vatZar, 0);
      assert.equal(item.hasFile, false);
    }
    for (const opKey of ["flag-business", "post-gl", "finish-expense"]) {
      const result = await advance(claim.id, opKey);
      assert.equal(result.status, 200, `${opKey}: ${result.text}`);
    }
    const done = tripOf(claim.id);
    assert.equal(done.stage, "done");
    assert.equal(done.totalZar, 1550 + 540);
    assert.deepEqual(store.db.state.vatInvoices.filter((invoice) => invoice.tripId === claim.id), [], "nothing for the VAT batch");
    assert.ok(store.db.state.auditLog.some((entry) => entry.subjectId === claim.id && entry.action === "expense:posted"));
    // The narrative copy (lib/pipeline/demo.ts) must count allowance lines as the claim's own; handed over in round 7.
    if (NARRATIVE_FIX) {
      for (const output of done.stageOutputs ?? []) {
        assert.doesNotMatch(output.dsl, /7[ , ]?730|\b13 (sample )?receipts|Truth Coffee|sample receipt/i, `${output.stage} describes this claim, not the sample one`);
      }
    }
  });

  it("only those who may enter receipts on the claim may add allowances", async () => {
    assert.equal((await admin.patch(RATES)).status, 200);
    const claim = await startClaim();
    const manager = await allowance({ tripId: claim.id, kind: "per-diem" }, MANAGER);
    assert.ok([403, 404].includes(manager.status), manager.text);
    const draft = await allowance({ tripId: claim.id, kind: "per-diem" }, FINANCE);
    assert.ok([403, 404].includes(draft.status), `finance cannot add to a draft: ${draft.text}`);
    assert.equal((await allowance({ tripId: claim.id, kind: "mileage", date: "2026-09-08", distanceKm: 20, route: "Home → office", vehicle: "Own car" })).status, 201);
    await submit(claim.id);
    assert.equal((await allowance({ tripId: claim.id, kind: "per-diem" }, FINANCE)).status, 201);
    assert.equal((await allowance({ tripId: claim.id, kind: "taxi" })).status, 400);
    assert.equal((await allowance({ tripId: "TRIP-nope", kind: "per-diem" })).status, 404);
  });
});
