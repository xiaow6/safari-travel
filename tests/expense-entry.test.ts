/**
 * Manual receipt entry on an expense claim, receipt/document access by
 * organisation and role, and the local document store. Real route handlers,
 * sign-in required, in-memory data, documents in a temporary directory,
 * network blocked.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let storage: typeof import("../lib/expenses/storage");
let loginRoute: typeof import("../app/api/auth/login/route");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");
let expensesRoute: typeof import("../app/api/expenses/route");
let reviewRoute: typeof import("../app/api/expenses/review/route");
let receiptsRoute: typeof import("../app/api/expenses/receipts/route");
let receiptRoute: typeof import("../app/api/expenses/receipts/[id]/route");
let fileRoute: typeof import("../app/api/expenses/receipts/[id]/file/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
let fileDir: string;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();

const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-test";
const FELLOW = "USR-naledi"; // added as a traveller on the claim
const MANAGER = "USR-tshabalala"; // Sipho's manager
const OTHER_ORG = "ORG-other";
const OTHER_USER = "USR-other-user";
const OTHER_FINANCE = "USR-other-finance";
const OTHER_ADMIN = "USR-other-admin";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(64)]);
const PDF = new Uint8Array([...Buffer.from("%PDF-1.7\n"), ...randomBytes(64)]);

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  fileDir = await mkdtemp(join(tmpdir(), "safiri-receipt-files-"));
  process.env.SAFIRI_RECEIPT_FILE_DIR = fileDir;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Receipt entry tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  storage = await import("../lib/expenses/storage");
  loginRoute = await import("../app/api/auth/login/route");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
  expensesRoute = await import("../app/api/expenses/route");
  reviewRoute = await import("../app/api/expenses/review/route");
  receiptsRoute = await import("../app/api/expenses/receipts/route");
  receiptRoute = await import("../app/api/expenses/receipts/[id]/route");
  fileRoute = await import("../app/api/expenses/receipts/[id]/file/route");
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
  cookies.clear();
  for (const entry of await readdir(fileDir)) await rm(join(fileDir, entry), { recursive: true, force: true });
  const state = store.db.state;
  state.users.push(person(ADMIN, ORG, "admin"));
  state.organizations.push({ id: OTHER_ORG, name: "Other Co", country: "KE" });
  state.users.push(person(OTHER_USER, OTHER_ORG, "employee"), person(OTHER_FINANCE, OTHER_ORG, "finance"), person(OTHER_ADMIN, OTHER_ORG, "admin"));
  for (const userId of [ADMIN, OTHER_USER, OTHER_FINANCE, OTHER_ADMIN, FELLOW, MANAGER, "USR-sipho", "USR-finance"]) {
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
  assert.equal(networkCalls, 0, "receipt entry tests make no network requests");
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

function formRequest(data: unknown, file: File | null, opts: { cookie?: string; method?: string } = {}): Request {
  const form = new FormData();
  form.set("data", JSON.stringify(data));
  if (file) form.set("file", file);
  return new Request("http://safiri.test/api", {
    method: opts.method ?? "POST",
    headers: opts.cookie ? { cookie: opts.cookie } : {},
    body: form,
  });
}

async function read(response: Response): Promise<{ status: number; body: Record<string, any> }> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body };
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
const currentTrip = (id: string) => store.db.state.trips.find((candidate) => candidate.id === id)!;
const receiptById = (id: string) => store.db.state.receipts.find((candidate) => candidate.id === id) ;

/** Scenario 06 claim (owner Sipho, stage match); created the demonstration way, then everything runs signed in. */
async function openClaim(): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === "06")!;
  process.env.SAFIRI_AUTH_MODE = "demo";
  try {
    const result = await read(await startRoute.POST(request({
      prompt: fixture.seedPrompt, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip), actorId: "USR-sipho",
    })));
    assert.ok(result.status < 300, JSON.stringify(result.body));
    const trip = (result.body.trip ?? result.body) as Trip;
    assert.equal(trip.stage, "match");
    return trip;
  } finally {
    process.env.SAFIRI_AUTH_MODE = "required";
  }
}

const api = {
  add: async (userId: string, body: Record<string, unknown>) => read(await receiptsRoute.POST(request(body, { cookie: await as(userId) }))),
  addWithFile: async (userId: string, body: Record<string, unknown>, file: File | null) =>
    read(await receiptsRoute.POST(formRequest(body, file, { cookie: await as(userId) }))),
  get: async (userId: string, id: string) => read(await receiptRoute.GET(request(undefined, { cookie: await as(userId) }), params(id))),
  patch: async (userId: string, id: string, body: Record<string, unknown>) =>
    read(await receiptRoute.PATCH(request(body, { cookie: await as(userId), method: "PATCH" }), params(id))),
  patchWithFile: async (userId: string, id: string, body: Record<string, unknown>, file: File) =>
    read(await receiptRoute.PATCH(formRequest(body, file, { cookie: await as(userId), method: "PATCH" }), params(id))),
  remove: async (userId: string, id: string) =>
    read(await receiptRoute.DELETE(request(undefined, { cookie: await as(userId), method: "DELETE" }), params(id))),
  file: async (userId: string, id: string) => fileRoute.GET(request(undefined, { cookie: await as(userId) }), params(id)),
  list: async (userId: string, tripId: string) =>
    read(await expensesRoute.GET(request(undefined, { cookie: await as(userId), url: `http://safiri.test/api/expenses?tripId=${tripId}` }))),
};

/** A taxi receipt that no default rule flags when a document and a valid tax invoice are supplied. */
const taxi = (tripId: string, extra: Record<string, unknown> = {}) => ({
  tripId, vendor: "Bolt · hotel → airport", date: "2026-09-09", amount: 150, currency: "ZAR", category: "ground",
  vatZar: 19.57, invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: "BOLT-77812" },
  description: "Return to the airport after the FSCA review.", ...extra,
});

async function storedFiles(): Promise<string[]> {
  const out: string[] = [];
  for (const dir of await readdir(fileDir).catch(() => [] as string[])) {
    for (const name of await readdir(join(fileDir, dir))) out.push(name);
  }
  return out.sort();
}

describe("adding receipts", () => {
  it("manual entry without a document: stated as manual, screened, queued for the missing document", async () => {
    const trip = await openClaim();
    const before = currentTrip(trip.id).totalZar;
    const { status, body } = await api.add("USR-sipho", taxi(trip.id));
    assert.equal(status, 201, JSON.stringify(body));
    assert.deepEqual(body.entry, { mode: "manual", ocr: false, note: body.entry.note });
    assert.match(body.entry.note, /entered by hand/);
    assert.equal(body.receipt.source, "manual");
    assert.equal(body.receipt.file, null);
    assert.equal(body.receipt.receiptAttached, false);
    assert.equal(body.item.state, "pending");
    assert.deepEqual(body.item.hits.map((hit: any) => hit.ruleId), ["missing-receipt"]);
    assert.equal(body.tripTotalZar, before + 150);
    assert.equal(store.db.state.vatInvoices.some((v) => v.receiptId === body.receipt.id), false, "no VAT claim while queued");
    const add = store.db.state.auditLog.find((e) => e.subjectId === body.receipt.id && e.action === "expense:receipt:add")!;
    assert.equal(add.actorId, "USR-sipho");
    assert.equal((add.payload as any).entry, "manual");
    assert.ok(store.db.state.auditLog.some((e) => e.action === "expense:screened" && (e.payload as any).pending.includes(body.receipt.id)));
  });

  it("with a document and a valid tax invoice: passes the rules, claims VAT, document downloads intact", async () => {
    const trip = await openClaim();
    const { status, body } = await api.addWithFile("USR-sipho", taxi(trip.id), new File([PNG], "bolt receipt.png", { type: "image/png" }));
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.item.state, "auto-approved", JSON.stringify(body.item.hits));
    assert.equal(body.receipt.receiptAttached, true);
    assert.deepEqual(Object.keys(body.receipt.file).sort(), ["contentType", "name", "sha256", "size", "uploadedAt", "uploadedBy"]);
    assert.equal(body.receipt.file.contentType, "image/png");
    assert.equal(body.receipt.file.uploadedBy, "USR-sipho");
    assert.equal(body.receipt.fileUrl, `/api/expenses/receipts/${body.receipt.id}/file`);
    assert.equal(JSON.stringify(body).includes(receiptById(body.receipt.id)!.file!.key), false, "the storage key is never sent");
    assert.equal(store.db.state.vatInvoices.filter((v) => v.receiptId === body.receipt.id).length, 1);
    assert.deepEqual(await storedFiles(), [receiptById(body.receipt.id)!.file!.key], "stored under the configured directory by its server key");

    const download = await api.file("USR-sipho", body.receipt.id);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "image/png");
    assert.match(download.headers.get("content-disposition")!, /^attachment; filename="bolt receipt.png"/);
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(new Uint8Array(await download.arrayBuffer()), PNG);
    const listed = await api.list("USR-sipho", trip.id);
    const row = listed.body.receipts.find((r: any) => r.id === body.receipt.id);
    assert.equal(row.file.key, undefined, "the list does not expose the storage key either");
  });

  it("foreign-currency receipts need the rand amount charged and are queued for finance", async () => {
    const trip = await openClaim();
    const { status, body } = await api.addWithFile("USR-sipho", {
      tripId: trip.id, vendor: "Java House Nairobi", date: "2026-09-08", amount: 1200, currency: "KES", amountZar: 168.4, category: "meals",
    }, new File([PDF], "java.pdf", { type: "application/pdf" }));
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.receipt.amountZar, 168.4);
    assert.equal(body.receipt.amountOriginal, 1200);
    assert.equal(body.receipt.currency, "KES");
    assert.ok(body.item.hits.some((hit: any) => hit.ruleId === "foreign-currency"));
  });

  it("rejects invalid details and documents on the server", async () => {
    const trip = await openClaim();
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ date: "2026-09-16" }, "date"], // after the business date 2026-09-15
      [{ date: "2026-02-30" }, "date"],
      [{ date: "2025-09-01" }, "date"], // more than a year old
      [{ date: "09/09/2026" }, "date"],
      [{ currency: "XYZ" }, "currency"],
      [{ currency: "zar" }, "currency"],
      [{ amount: 0 }, "amount"],
      [{ amount: -5 }, "amount"],
      [{ amount: 12.345 }, "amount"],
      [{ amount: "150" }, "amount"],
      [{ amount: 2_000_000 }, "amount"],
      [{ amountZar: 151 }, "amountZar"],
      [{ currency: "USD", vatZar: 0 }, "amountZar"],
      [{ currency: "USD", amountZar: 2700 }, "vatZar"], // foreign VAT is not SA input tax
      [{ vatZar: 25 }, "vatZar"], // above 15/115 of R 150
      [{ vatZar: -1 }, "vatZar"],
      [{ category: "fuel" }, "category"],
      [{ vendor: "" }, "vendor"],
      [{ vendor: "x".repeat(121) }, "vendor"],
      [{ vendor: "Bolt\u0000" }, "vendor"],
      [{ invoice: { kind: "full", colour: "red" } }, "invoice"],
      [{ invoice: { kind: "receipt" } }, "invoice"],
      [{ description: "x".repeat(501) }, "description"],
      [{ ocr: true }, "ocr"],
      [{ tripId: "" }, "tripId"],
    ];
    for (const [change, field] of bad) {
      const result = await api.add("USR-sipho", taxi(trip.id, change));
      assert.equal(result.status, 400, `${JSON.stringify(change)} → ${JSON.stringify(result.body)}`);
      assert.equal(result.body.field, field, JSON.stringify(change));
    }
    const files: Array<[File, number]> = [
      [new File([Buffer.from("just text")], "note.txt", { type: "text/plain" }), 415],
      [new File([PNG], "fake.pdf", { type: "application/pdf" }), 415],
      [new File([new Uint8Array(0)], "empty.png", { type: "image/png" }), 400],
      [new File([PNG, new Uint8Array(5 * 1024 * 1024)], "huge.png", { type: "image/png" }), 413],
      [new File([Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")], "x.svg", { type: "image/svg+xml" }), 415],
    ];
    for (const [file, statusCode] of files) {
      const result = await api.addWithFile("USR-sipho", taxi(trip.id), file);
      assert.equal(result.status, statusCode, `${file.name} → ${JSON.stringify(result.body)}`);
    }
    // Extra form parts and malformed bodies.
    const form = new FormData();
    form.set("data", JSON.stringify(taxi(trip.id)));
    form.set("path", "../../etc/passwd");
    assert.equal((await read(await receiptsRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie: await as("USR-sipho") }, body: form })))).status, 400);
    assert.equal((await read(await receiptsRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie: await as("USR-sipho"), "content-type": "application/json" }, body: "[1]" })))).status, 400);
    assert.equal(store.db.state.receipts.filter((r) => r.tripId === trip.id).length, 13, "nothing was added");
    assert.deepEqual(await storedFiles(), [], "no document is left behind by a refused request");
  });

  it("finance and administrators of the organisation may add once the claim is submitted; the claim must be open", async () => {
    const trip = await openClaim();
    // D4: a draft is the owner's; finance and administrators cannot add to it.
    for (const userId of ["USR-finance", ADMIN]) assert.ok([403, 404].includes((await api.add(userId, taxi(trip.id))).status), userId);
    // Submitted (resolve stage): still open for additions, now by finance and administrators too.
    assert.equal((await read(await advanceRoute.POST(request({ opKey: "review-flags", expectedStage: "match" }, { cookie: await as("USR-sipho") }), params(trip.id)))).status, 200);
    assert.equal(currentTrip(trip.id).stage, "resolve");
    assert.equal((await api.add("USR-finance", taxi(trip.id))).status, 201);
    assert.equal((await api.add(ADMIN, taxi(trip.id, { vendor: "Bolt · office → hotel" }))).status, 201);
    assert.equal((await api.add("USR-sipho", taxi(trip.id, { vendor: "Late taxi" }))).status, 201);
    // Past review: closed.
    currentTrip(trip.id).stage = "vat-batch";
    const closed = await api.add("USR-sipho", taxi(trip.id, { vendor: "Too late" }));
    assert.equal(closed.status, 409);
    assert.equal(closed.body.code, "claim_closed");
  });
});

describe("editing and removing receipts", () => {
  it("edit re-screens the receipt, records the changes, and replaces or drops the document", async () => {
    const trip = await openClaim();
    const added = await api.addWithFile("USR-sipho", taxi(trip.id), new File([PNG], "first.png", { type: "image/png" }));
    const id = added.body.receipt.id;
    const firstKey = receiptById(id)!.file!.key;
    assert.equal(added.body.item.state, "auto-approved");

    // A personal keyword in the vendor sends it to the queue; the amount follows for a ZAR receipt.
    const edited = await api.patch("USR-sipho", id, { vendor: "Bolt · airport → gym", amount: 120, vatZar: 15.65 });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.receipt.amountZar, 120);
    assert.equal(edited.body.item.state, "pending");
    assert.ok(edited.body.item.hits.some((hit: any) => hit.ruleId === "personal-keyword"));
    assert.equal(store.db.state.vatInvoices.some((v) => v.receiptId === id), false, "VAT claim withdrawn while queued");
    const editAudit = store.db.state.auditLog.find((e) => e.action === "expense:receipt:edit" && e.subjectId === id)!;
    assert.deepEqual(Object.keys((editAudit.payload as any).changes).sort(), ["amountZar", "vatZar", "vendor"]);
    assert.deepEqual((editAudit.payload as any).changes.amountZar, { from: 150, to: 120 });

    const replaced = await api.patchWithFile("USR-sipho", id, {}, new File([PDF], "second.pdf", { type: "application/pdf" }));
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
    assert.equal(replaced.body.receipt.file.contentType, "application/pdf");
    const secondKey = receiptById(id)!.file!.key;
    assert.notEqual(secondKey, firstKey);
    assert.deepEqual(await storedFiles(), [secondKey], "the replaced document is deleted");

    const dropped = await api.patch("USR-sipho", id, { removeFile: true, vendor: "Bolt · airport → hotel" });
    assert.equal(dropped.status, 200);
    assert.equal(dropped.body.receipt.file, null);
    assert.deepEqual(dropped.body.item.hits.map((hit: any) => hit.ruleId), ["missing-receipt"]);
    assert.deepEqual(await storedFiles(), []);
    assert.equal((await api.file("USR-sipho", id)).status, 404);

    for (const [body, field] of [[{ removeFile: "yes" }, "removeFile"], [{ amount: 0 }, "amount"], [{ tripId: "TRIP-x" }, "tripId"]] as const) {
      const result = await api.patch("USR-sipho", id, body as Record<string, unknown>);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.body.field, field);
    }
  });

  it("remove deletes the receipt, its VAT claim and its document, and is audited", async () => {
    const trip = await openClaim();
    const added = await api.addWithFile("USR-sipho", taxi(trip.id), new File([PNG], "r.png", { type: "image/png" }));
    const id = added.body.receipt.id;
    const total = currentTrip(trip.id).totalZar;
    const removed = await api.remove("USR-sipho", id);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.tripTotalZar, total - 150);
    assert.equal(receiptById(id), undefined);
    assert.equal(store.db.state.vatInvoices.some((v) => v.receiptId === id), false);
    assert.deepEqual(await storedFiles(), []);
    const audit = store.db.state.auditLog.find((e) => e.action === "expense:receipt:remove" && e.subjectId === id)!;
    assert.equal(audit.actorId, "USR-sipho");
    assert.equal((audit.payload as any).amountZar, 150);
    assert.equal((await api.remove("USR-sipho", id)).status, 404);
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("the owner edits freely until submitting; finance decides only after; changes stop at submission", async () => {
    const trip = await openClaim();
    const added = await api.add("USR-sipho", taxi(trip.id));
    const id = added.body.receipt.id;
    const review = async (userId: string) => read(await reviewRoute.POST(request({ receiptId: id, action: "approve" }, { cookie: await as(userId) })));
    // Draft: finance cannot see, let alone decide, the receipt; the owner may still change it.
    assert.equal((await review("USR-finance")).status, 404);
    assert.equal((await api.patch("USR-sipho", id, { amount: 140, vatZar: 0 })).status, 200);

    assert.equal((await read(await advanceRoute.POST(request({ opKey: "review-flags", expectedStage: "match" }, { cookie: await as("USR-sipho") }), params(trip.id)))).status, 200);
    for (const result of [await api.patch("USR-sipho", id, { amount: 130, vatZar: 0 }), await api.remove("USR-sipho", id)]) {
      assert.equal(result.status, 409);
      assert.equal(result.body.code, "claim_closed");
    }
    assert.equal((await review("USR-finance")).status, 200);
    assert.equal((await api.patch("USR-sipho", id, { amount: 120, vatZar: 0 })).body.code, "claim_closed");
  });

  it("a receipt finance decided cannot be changed even if its claim is back in match (records from before submission existed)", async () => {
    const trip = await openClaim();
    const id = (await api.add("USR-sipho", taxi(trip.id))).body.receipt.id;
    currentTrip(trip.id).stage = "resolve";
    assert.equal((await read(await reviewRoute.POST(request({ receiptId: id, action: "approve" }, { cookie: await as("USR-finance") })))).status, 200);
    currentTrip(trip.id).stage = "match";
    const decided = await api.patch("USR-sipho", id, { amount: 140, vatZar: 0 });
    assert.equal(decided.status, 409);
    assert.equal(decided.body.code, "already_decided");
    assert.doesNotMatch(decided.body.error, /\(approved\)|\(rejected\)/, "no internal state value in the message");
    assert.equal((await api.remove("USR-sipho", id)).body.code, "already_decided");
  });
});

describe("receipt access", () => {
  async function claimWithDocument() {
    const trip = await openClaim();
    currentTrip(trip.id).travellerIds.push(FELLOW);
    const added = await api.addWithFile("USR-sipho", taxi(trip.id), new File([PNG], "r.png", { type: "image/png" }));
    assert.equal(added.status, 201);
    const id = added.body.receipt.id as string;
    // D4: before submission the receipt and its document are the owner's alone.
    for (const userId of ["USR-finance", ADMIN]) {
      assert.equal((await api.get(userId, id)).status, 404, `${userId} before submission`);
      assert.equal((await api.file(userId, id)).status, 404, `${userId} file before submission`);
    }
    assert.equal((await read(await advanceRoute.POST(request({ opKey: "review-flags", expectedStage: "match" }, { cookie: await as("USR-sipho") }), params(trip.id)))).status, 200);
    return { trip, id };
  }

  it("owner, finance and administrators of the organisation can read the receipt and its document", async () => {
    const { id } = await claimWithDocument();
    for (const userId of ["USR-sipho", "USR-finance", ADMIN]) {
      assert.equal((await api.get(userId, id)).status, 200, userId);
      const download = await api.file(userId, id);
      assert.equal(download.status, 200, userId);
      assert.deepEqual(new Uint8Array(await download.arrayBuffer()), PNG);
    }
  });

  it("a fellow traveller and the owner's manager get nothing; changes are refused", async () => {
    const { trip, id } = await claimWithDocument();
    for (const userId of [FELLOW, MANAGER]) {
      assert.equal((await api.get(userId, id)).status, 404, userId);
      assert.equal((await api.file(userId, id)).status, 404, `${userId} file`);
      assert.equal((await api.patch(userId, id, { vendor: "x" })).status, 404, userId);
      assert.equal((await api.remove(userId, id)).status, 404, userId);
      const listed = await api.list(userId, trip.id);
      assert.deepEqual(listed.body.receipts, [], `${userId} sees no receipts of the claim`);
    }
    // Neither a fellow traveller of the booking nor the owner's manager can see
    // a claim at all, so it is hidden from both.
    assert.equal((await api.add(FELLOW, taxi(trip.id))).status, 404);
    assert.equal((await api.add(MANAGER, taxi(trip.id))).status, 404);
  });

  it("another organisation's people, finance and administrators included, get 404 everywhere", async () => {
    const { trip, id } = await claimWithDocument();
    for (const userId of [OTHER_USER, OTHER_FINANCE, OTHER_ADMIN]) {
      assert.equal((await api.get(userId, id)).status, 404, userId);
      assert.equal((await api.file(userId, id)).status, 404, `${userId} file`);
      assert.equal((await api.patch(userId, id, { vendor: "x" })).status, 404, userId);
      assert.equal((await api.remove(userId, id)).status, 404, userId);
      assert.equal((await api.add(userId, taxi(trip.id))).status, 404, userId);
      assert.deepEqual((await api.list(userId, trip.id)).body.receipts, [], userId);
    }
    assert.ok(receiptById(id), "nothing was changed");
  });

  it("signed-out requests are refused", async () => {
    const { id } = await claimWithDocument();
    assert.equal((await fileRoute.GET(request(), params(id))).status, 401);
    assert.equal((await receiptsRoute.POST(request({}))).status, 401);
  });
});

describe("local document store", () => {
  it("only accepts its own keys and never resolves a path outside its directory", async () => {
    const disk = new storage.LocalDiskReceiptFileStore(fileDir);
    const key = await disk.put(PDF);
    assert.match(key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(await disk.get(key), PDF);
    for (const bad of ["../../etc/passwd", "/etc/passwd", "..", "", `${key}/../x`, key.toUpperCase()]) {
      assert.equal(await disk.get(bad), null, bad);
      await disk.delete(bad);
    }
    await disk.delete(key);
    assert.equal(await disk.get(key), null);
  });

  it("uses memory, not .local, for in-memory data without a configured directory", async () => {
    const configured = process.env.SAFIRI_RECEIPT_FILE_DIR;
    delete process.env.SAFIRI_RECEIPT_FILE_DIR;
    try {
      assert.ok(storage.receiptFileStore() instanceof storage.MemoryReceiptFileStore);
    } finally {
      process.env.SAFIRI_RECEIPT_FILE_DIR = configured;
    }
    assert.ok(storage.receiptFileStore() instanceof storage.LocalDiskReceiptFileStore);
  });
});

describe("round 11 Y4: reading a receipt to prefill the entry", () => {
  it("the stand-in reads nothing; a reader's values prefill; nothing is saved until submit, which records read, corrected and typed", async () => {
    const readRoute = await import("../app/api/expenses/receipts/read/route");
    const providers = await import("../lib/providers");
    const reading = await import("../lib/providers/receipt-reading");
    const trip = await openClaim();
    const receiptsBefore = store.db.state.receipts.length;
    const readAs = async (userId: string, file: File | null, data: Record<string, unknown> = { tripId: trip.id }) =>
      read(await readRoute.POST(formRequest(data, file, { cookie: await as(userId) })));
    const doc = () => new File([PDF], "taxi.pdf", { type: "application/pdf" });

    // Default: nothing read, nothing saved, no document stored.
    let r = await readAs("USR-sipho", doc());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.prefill, {});
    assert.equal(r.body.reader, "local-none");
    assert.equal(r.body.saved, false);
    assert.equal(store.db.state.receipts.length, receiptsBefore);
    assert.deepEqual(await storedFiles(), []);
    assert.equal((await readAs("USR-sipho", null)).status, 400, "the document is required");
    assert.equal((await readAs(OTHER_USER, doc())).status, 404, "another organisation's claim is not found");

    // A reader that knows this document.
    providers.setReceiptReader({ name: "test", read: async () => ({ reader: "test", note: "Check every value.", fields: {
      vendor: { value: "Bolt · hotel → airport", confidence: 0.95 }, amount: { value: 160, confidence: 0.8 },
      currency: { value: "ZAR", confidence: 0.99 }, invoiceKind: { value: "abridged", confidence: 0.75 },
    } }) });
    try {
      reading.clearReadingCache();
      r = await readAs("USR-sipho", doc());
      assert.deepEqual(r.body.prefill, { vendor: "Bolt · hotel → airport", amount: 160, currency: "ZAR", invoiceKind: "abridged" });
      assert.equal(store.db.state.receipts.length, receiptsBefore, "reading saved nothing");

      // Submitted with a corrected amount and a typed date and VAT.
      const added = await api.addWithFile("USR-sipho", { ...taxi(trip.id), readFromFile: true }, doc());
      assert.equal(added.status, 201, JSON.stringify(added.body));
      const saved = receiptById(added.body.receipt.id)!;
      assert.equal(saved.entry?.reader, "test");
      assert.deepEqual(saved.entry?.sources, { vendor: "read", date: "typed", amount: "corrected", currency: "read", vatZar: "typed", invoiceKind: "read" });
      assert.equal(saved.amountZar, 150, "the person's value is saved, not the reader's");
      const audit = store.db.state.auditLog.find((e) => e.subjectId === saved.id && e.action === "expense:receipt:add")!;
      assert.equal((audit.payload as Record<string, unknown>).entry, "reader-assisted");

      // Without readFromFile the entry is manual and records nothing.
      const manual = await api.addWithFile("USR-sipho", taxi(trip.id, { invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: "BOLT-77813" } }), doc());
      assert.equal(manual.status, 201, JSON.stringify(manual.body));
      assert.equal(receiptById(manual.body.receipt.id)!.entry, undefined);
      assert.equal((await api.add("USR-sipho", { ...taxi(trip.id), readFromFile: true })).status, 400, "readFromFile needs the document");
    } finally {
      providers.setReceiptReader();
      reading.clearReadingCache();
    }
  });
});
