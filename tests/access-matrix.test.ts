/**
 * Access-control matrix for SAFIRI_AUTH_MODE=required: every route under
 * app/api × every kind of caller → expected HTTP status, run against the real
 * route handlers with an in-memory store, network and model access blocked.
 *
 * Callers (organisation A is the seeded one, B is made by create-org):
 *   anon       no session
 *   owner      USR-sipho, who booked the group trip and owns the expense claim
 *   employee   an unrelated colleague in A (not on the trip)
 *   traveller  a fellow traveller listed on the group trip
 *   manager    the approver recorded for the group trip's approval gate
 *   finance    USR-finance
 *   admin      an administrator of A
 *   bEmployee / bManager / bFinance / bAdmin   the same roles in B
 *
 * Expected value per cell: an exact status, or PASS = "gets past access
 * control" (any status that is not 401, 403, 404 or 5xx — e.g. 200, or a
 * business 400/409 because the request is valid for the caller but not for
 * the trip's current stage). Every row runs on a fresh copy of the same
 * fixture state, so mutating rows do not affect each other.
 *
 * Known gaps in handlers owned by other sessions are written as tests named
 * "GAP: …" that fail today and are skipped with the hand-over reason.
 */
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { Trip, User } from "../lib/db/schema";

type DBState = typeof import("../lib/db/store").db.state;

const PASS = "PASS" as const;
type Expect = number | typeof PASS;

const ACTORS = ["anon", "owner", "employee", "traveller", "manager", "finance", "admin", "bEmployee", "bManager", "bFinance", "bAdmin"] as const;
type Actor = typeof ACTORS[number];
type Row = Record<Actor, Expect>;

let store: typeof import("../lib/db/store");
let sessionLib: typeof import("../lib/auth/session");
let limiter: typeof import("../lib/auth/rate-limit");
let queue: typeof import("../lib/expenses/queue");
const routes: Record<string, Record<string, (req: Request, ctx?: unknown) => Promise<Response> | Response>> = {};

const originalFetch = globalThis.fetch;
let networkCalls = 0;
let snapshot: DBState;
const ids = {} as Record<Actor, string> & { trip: string; claim: string; receipt: string; draft: string; draftReceipt: string; awaitingReceipt: string; paidBooking: string; paidLeg: string; feedback: string; collectToken: string; notification: string; orgA: string; orgB: string };
const cookies = {} as Record<Actor, string | undefined>;
const bodies: string[] = [];

const ROUTE_FILES = {
  health: "../app/api/health/route",
  demo: "../app/api/demo/route",
  me: "../app/api/auth/me/route",
  login: "../app/api/auth/login/route",
  logout: "../app/api/auth/logout/route",
  setPassword: "../app/api/auth/set-password/route",
  scenarios: "../app/api/scenarios/route",
  stages: "../app/api/stages/route",
  flights: "../app/api/inventory/flights/route",
  hotels: "../app/api/inventory/hotels/route",
  trips: "../app/api/trips/route",
  start: "../app/api/trips/start/route",
  trip: "../app/api/trips/[id]/route",
  advance: "../app/api/trips/[id]/advance/route",
  cart: "../app/api/trips/[id]/cart/route",
  clarify: "../app/api/trips/[id]/clarify/route",
  collect: "../app/api/trips/[id]/collect/route",
  editBrief: "../app/api/trips/[id]/edit-brief/route",
  export: "../app/api/trips/[id]/export/route",
  retryStage: "../app/api/trips/[id]/retry-stage/route",
  startExpense: "../app/api/trips/[id]/start-expense/route",
  collectToken: "../app/api/collect/[token]/route",
  collectOcr: "../app/api/collect/[token]/ocr/route",
  collectSubmit: "../app/api/collect/[token]/submit/route",
  expenses: "../app/api/expenses/route",
  review: "../app/api/expenses/review/route",
  respond: "../app/api/expenses/respond/route",
  resolve: "../app/api/expenses/resolve/route",
  receipts: "../app/api/expenses/receipts/route",
  receipt: "../app/api/expenses/receipts/[id]/route",
  receiptFile: "../app/api/expenses/receipts/[id]/file/route",
  receiptRead: "../app/api/expenses/receipts/read/route",
  reports: "../app/api/reports/summary/route",
  hotelCaps: "../app/api/admin/hotel-caps/route",
  destinations: "../app/api/admin/destinations/route",
  profileRequirement: "../app/api/admin/profile-requirement/route",
  audit: "../app/api/audit/route",
  adminUsers: "../app/api/admin/users/route",
  adminUser: "../app/api/admin/users/[id]/route",
  deactivate: "../app/api/admin/users/[id]/deactivate/route",
  reactivate: "../app/api/admin/users/[id]/reactivate/route",
  invite: "../app/api/admin/users/[id]/invite/route",
  approvalPolicy: "../app/api/admin/approval-policy/route",
  expenseRules: "../app/api/admin/expense-rules/route",
  notifications: "../app/api/admin/notifications/route",
  retryNotification: "../app/api/admin/notifications/[id]/retry/route",
  reassign: "../app/api/admin/trips/[id]/reassign/route",
  profile: "../app/api/profile/route",
  profileProtected: "../app/api/profile/protected/route",
  profileUser: "../app/api/profile/[userId]/route",
  profileReadiness: "../app/api/profile/readiness/route",
  profilePreferences: "../app/api/profile/preferences/route",
  allowances: "../app/api/expenses/allowances/route",
  adminAllowances: "../app/api/admin/allowances/route",
  approvalSla: "../app/api/admin/approval-sla/route",
  approvalsInbox: "../app/api/approvals-inbox/route",
  outOfOffice: "../app/api/approvals-inbox/out-of-office/route",
  outOfOfficeId: "../app/api/approvals-inbox/out-of-office/[id]/route",
  usersImport: "../app/api/admin/users/import/route",
  usersExport: "../app/api/admin/users/export/route",
  setupLinks: "../app/api/admin/users/setup-links/route",
  adminOrganisation: "../app/api/admin/organisation/route",
  fxRates: "../app/api/admin/fx-rates/route",
  fxRate: "../app/api/expenses/fx-rate/route",
  costCentres: "../app/api/admin/cost-centres/route",
  costCentre: "../app/api/admin/cost-centres/[id]/route",
  adminAudit: "../app/api/admin/audit/route",
  deskTrips: "../app/api/travel-desk/trips/route",
  deskTrip: "../app/api/travel-desk/trips/[id]/route",
  deskItem: "../app/api/travel-desk/trips/[id]/items/[key]/route",
  deskIssue: "../app/api/travel-desk/trips/[id]/items/[key]/issue/route",
  deskReopen: "../app/api/travel-desk/trips/[id]/items/[key]/reopen/route",
  deskPrice: "../app/api/travel-desk/trips/[id]/items/[key]/price-decision/route",
  deskFile: "../app/api/travel-desk/trips/[id]/items/[key]/file/route",
  deskTravellers: "../app/api/travel-desk/trips/[id]/travellers/route",
  priceReviews: "../app/api/travel-desk/price-reviews/route",
  tolerance: "../app/api/admin/fulfilment-tolerance/route",
  signIn: "../app/api/admin/sign-in/route",
  readiness: "../app/api/admin/pilot-readiness/route",
  testEmail: "../app/api/admin/pilot-readiness/test-email/route",
  oidc: "../app/api/auth/oidc/route",
  oidcStart: "../app/api/auth/oidc/start/route",
  oidcCallback: "../app/api/auth/oidc/callback/route",
  travelling: "../app/api/travelling/route",
  people: "../app/api/people/route",
  feedback: "../app/api/feedback/route",
  adminFeedback: "../app/api/admin/feedback/route",
  adminFeedbackId: "../app/api/admin/feedback/[id]/route",
  approvalDigest: "../app/api/admin/approval-digest/route",
} as const;

/** A test-only data key (random per run); protected profile fields need one with real sign-in. */
const MATRIX_DATA_KEY = randomBytes(32).toString("base64");
const DOCUMENT_NUMBER = "M1234567";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  process.env.SAFIRI_DATA_KEY = MATRIX_DATA_KEY;
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Access-matrix tests attempted a network request");
  };
  store = await import("../lib/db/store");
  sessionLib = await import("../lib/auth/session");
  limiter = await import("../lib/auth/rate-limit");
  queue = await import("../lib/expenses/queue");
  for (const [key, file] of Object.entries(ROUTE_FILES)) routes[key] = await import(file);
  const { seed } = await import("../lib/seed/seed");
  const { SCENARIOS } = await import("../lib/pipeline/scenarios");
  const { createOrg } = await import("../scripts/create-org");
  seed(42);
  store.db.bootstrapped = true;
  const users = store.db.state.users;
  const sipho = users.find((user) => user.id === "USR-sipho")!;
  ids.orgA = sipho.orgId;

  // Organisation A: an administrator (the seed has none).
  const adminA: User = { ...structuredClone(sipho), id: "USR-matrix-admin", email: "matrix-admin@safiri.test", role: "admin", firstName: "Ada", lastName: "Admin" };
  delete adminA.managerId;
  delete adminA.onBehalfGrants;
  users.push(adminA);

  // Fixtures are built in demo mode (as the presentation would), then the
  // whole matrix runs in required mode.
  const scenario = (id: string) => SCENARIOS.find((item) => item.id === id)!;
  const startDemo = async (id: string) => {
    const fixture = scenario(id);
    const response = await routes.start.POST(post("/api/trips/start", {
      prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip),
    }));
    const body = await response.json() as { trip: Trip };
    assert.equal(response.status, 200, JSON.stringify(body));
    return body.trip;
  };
  const group = await startDemo("03");
  ids.trip = group.id;
  assert.equal(group.stage, "approve", "the group trip waits at its approval gate");
  const claim = await startDemo("06");
  ids.claim = claim.id;
  // D4: the claim reaches finance once the owner submits it (leaves match).
  const submitted = await routes.advance.POST(post(`/api/trips/${claim.id}/advance`, { opKey: "review-flags", actorId: "USR-sipho", expectedStage: "match" }), params(claim.id));
  assert.equal(submitted.status, 200, await submitted.clone().text());
  // A second claim of the owner, still a draft: finance and admin must not see it.
  const draft = await startDemo("06");
  ids.draft = draft.id;
  assert.equal(draft.stage, "match", "the second claim is still a draft");
  ids.draftReceipt = store.db.state.receipts.find((item) => item.tripId === draft.id && item.status === "flag")!.id;
  // The receipt the rules flagged: it waits in finance's queue.
  const receipt = store.db.state.receipts.find((item) => item.tripId === claim.id && item.status === "flag");
  assert.ok(receipt, "the claim has a flagged receipt");
  ids.receipt = receipt.id;
  // A second one already sent back to the employee, for /respond.
  const other = store.db.state.receipts.find((item) => item.tripId === claim.id && item.id !== receipt.id)!;
  ids.awaitingReceipt = other.id;
  await store.db.tx(() => {
    (other as { review?: { state: string } }).review!.state = "pending";
    queue.requestInfo(other as Parameters<typeof queue.requestInfo>[0], "Please attach the slip", "USR-finance");
  });

  // A finished, paid booking of the owner, not yet claimed.
  const single = await startDemo("01");
  const confirmed = await routes.advance.POST(post(`/api/trips/${single.id}/advance`, { opKey: "confirm-booking", actorId: "USR-sipho" }), params(single.id));
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  // Delivered bookings close by themselves (AUTO_CLOSE_DELIVERED).
  assert.equal(((await confirmed.json()) as { trip: { stage: string } }).trip.stage, "done");
  ids.paidBooking = single.id;
  // Round 10: the travel desk works on its first booked leg; a pilot user's feedback note.
  const { legKey } = await import("../lib/org/fulfilment");
  const paid = store.db.state.trips.find((trip) => trip.id === single.id)!;
  ids.paidLeg = legKey(paid.bookings[0], 0);
  await store.db.tx(() => {
    const org = store.db.state.organizations.find((candidate) => candidate.id === paid.orgId)!;
    (org.feedback ??= []).push({ id: "FBK-matrix", userId: "USR-sipho", page: "hub", text: "The matrix note.", at: new Date().toISOString() });
  });
  ids.feedback = "FBK-matrix";

  // A collection link for one of the travellers.
  const collected = await routes.collect.POST(post(`/api/trips/${ids.trip}/collect`, { actorId: "USR-sipho" }), params(ids.trip));
  assert.equal(collected.status, 200, await collected.clone().text());
  ids.collectToken = store.db.state.collectionSessions.find((item) => item.tripId === ids.trip)!.token;

  ids.owner = "USR-sipho";
  ids.finance = "USR-finance";
  ids.admin = adminA.id;
  ids.manager = group.approvalWorkflow!.steps.find((step) => step.key === "approve")!.actorId;
  ids.traveller = group.travellerIds.find((id) => id !== ids.owner && id !== ids.manager && users.find((user) => user.id === id)?.role === "employee")!;
  ids.employee = users.find((user) => user.orgId === ids.orgA && user.role === "employee" && /^USR-\d+$/.test(user.id) &&
    !group.travellerIds.includes(user.id) && user.department !== sipho.department)!.id;
  assert.ok(ids.traveller && ids.employee && ids.manager, "all organisation-A callers exist");
  assert.notEqual(ids.manager, ids.owner);
  assert.equal(users.find((user) => user.id === ids.manager)!.role === "finance", false, "the approver is not finance");
  // A claim made from a group booking keeps the booking's travellers
  // (start-expense copies travellerIds): the fellow traveller is listed on it.
  await store.db.tx(() => {
    const claimTrip = store.db.state.trips.find((trip) => trip.id === ids.claim)!;
    if (!claimTrip.travellerIds.includes(ids.traveller)) claimTrip.travellerIds.push(ids.traveller);
  });

  // Organisation B, made by the real script, with the same roles.
  const orgB = await createOrg({ name: "Matrix Freight", country: "KE" });
  ids.orgB = orgB.organization.id;
  const memberB = (key: string, role: User["role"]): string => {
    const user: User = {
      id: `USR-mb-${key}`, orgId: orgB.organization.id, email: `${key}@matrix-freight.test`, firstName: key, lastName: "Mb",
      role, tier: 2, costCentreId: orgB.costCentre.id, department: "Logistics",
    };
    users.push(user);
    return user.id;
  };
  ids.bManager = memberB("manager", "manager");
  ids.bEmployee = memberB("employee", "employee");
  users.find((user) => user.id === ids.bEmployee)!.managerId = ids.bManager;
  ids.bFinance = memberB("finance", "finance");
  ids.bAdmin = memberB("admin", "admin");

  // One failed e-mail of organisation A for the retry route.
  await store.db.tx(() => {
    store.db.state.notificationOutbox.push({
      ...(structuredClone(store.db.state.notificationOutbox.find((row) => row.orgId === ids.orgA)) ?? {}),
      id: "NTF-matrix", orgId: ids.orgA, status: "failed", attempts: 5, createdAt: new Date().toISOString(),
    } as DBState["notificationOutbox"][number]);
  });

  // The fellow traveller's own profile, with a travel document.
  const profileLib = await import("../lib/profile");
  await store.db.tx(() => {
    const traveller = users.find((user) => user.id === ids.traveller)!;
    profileLib.applyProfilePatch(traveller.id, traveller, profileLib.parseProfilePatch({
      acceptNotice: profileLib.PROFILE_NOTICE.version,
      legalName: { givenNames: traveller.firstName, surname: traveller.lastName },
      document: { type: "passport", country: "ZAF", expiresOn: "2031-01-31", number: DOCUMENT_NUMBER },
      dateOfBirth: "1990-04-02", nationality: "ZAF",
    }));
  });

  // Sessions straight from the session layer (sign-in itself is covered in auth.test.ts).
  cookies.anon = undefined;
  for (const actor of ACTORS) {
    if (actor === "anon") continue;
    const { token } = await store.db.tx(() => sessionLib.createSession(ids[actor]));
    cookies[actor] = `${sessionLib.SESSION_COOKIE}=${token}`;
  }
  // Callers whose role is manager, director or executive see their reporting line.
  const roleOf = (actor: Actor) => users.find((user) => user.id === ids[actor])?.role;
  Object.assign(TRAVELLING, Object.fromEntries((["owner", "employee", "traveller", "manager"] as const).filter((actor) => ["manager", "director", "executive"].includes(roleOf(actor) ?? "")).map((actor) => [actor, 200])));
  snapshot = structuredClone(store.db.state);
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_DATA_KEY;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "the matrix makes no network requests");
  for (const body of bodies) assert.doesNotMatch(body, /scrypt\$|passwordHash|tokenHash/, "no credential material in any response");
});

function params(id: string) {
  return { params: Promise.resolve({ id, token: id }) };
}

function post(path: string, body: unknown, cookie?: string, method = "POST"): Request {
  return new Request(`http://safiri.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

function multipart(path: string, data: unknown, file: File, cookie?: string): Request {
  const form = new FormData();
  form.set("data", JSON.stringify(data));
  form.set("file", file);
  return new Request(`http://safiri.test${path}`, { method: "POST", headers: cookie ? { cookie } : {}, body: form });
}

function get(path: string, cookie?: string): Request {
  return new Request(`http://safiri.test${path}`, { headers: cookie ? { cookie } : {} });
}

/** Builds one request for a caller; `cookie` is undefined for anon. */
interface Case {
  name: string;
  call: (cookie: string | undefined) => Promise<Response> | Response;
  expect: Row;
}

/* ---------- expectation shorthands ---------------------------------- */

const row = (base: Expect, overrides: Partial<Row> = {}): Row =>
  Object.fromEntries(ACTORS.map((actor) => [actor, overrides[actor] ?? (actor === "anon" ? 401 : base)])) as Row;

/** Public: the same answer with or without a session. */
const PUBLIC = (status: Expect = 200) => Object.fromEntries(ACTORS.map((actor) => [actor, status])) as Row;
/** Any signed-in person of any organisation. */
const SIGNED_IN = row(200);
/** Group trip, full view: owner, approver, admin. Traveller limited (403); others and B see nothing (404). */
const TRIP_FULL = (allowed: Expect = 200) => row(404, { owner: allowed, manager: allowed, admin: allowed, traveller: 403 });
/** Group trip, itinerary view also open to the traveller. */
const TRIP_VIEW = row(404, { owner: 200, manager: 200, admin: 200, traveller: 200 });
/** A search that records offers against the trip needs the right to change it: owner or admin. */
const TRIP_SEARCH = row(404, { owner: 200, admin: 200, manager: 403, traveller: 403 });
/** Group trip, changes: owner or admin; the approver may read but not operate. */
const TRIP_OPERATE = row(404, { owner: PASS, admin: PASS, manager: 403, traveller: 403 });
/** Expense decisions: finance or admin of A, not on their own claim. The booking's approver does not see receipts at all. */
const CLAIM_DECIDE = row(404, { finance: 200, admin: 200, owner: 403 });
/** Expense answer: the claim's owner (or delegate). */
const CLAIM_RESPOND = row(404, { owner: 200, finance: 403, admin: 403 });
/** A receipt and its document: the claim's owner, finance and admin of A; hidden from everyone else, the approver included. */
const RECEIPT_READ = (found: Expect = 200) => row(404, { owner: found, finance: found, admin: found });
/** An expense claim through the trip routes: owner (or delegate), finance and admin of A. A listed traveller sees nothing (404). */
const CLAIM_VIEW = (allowed: Expect = 200) => row(404, { owner: allowed, finance: allowed, admin: allowed });
/** Admin collection routes: each administrator in their own organisation. */
const ADMIN_OWN_ORG = (status: Expect = 200, bAdmin: Expect = status) => row(403, { admin: status, bAdmin });
/** Admin routes on an A record: A's administrator only; B's sees it as missing. */
const ADMIN_A_RECORD = (status: Expect = 200) => row(403, { admin: status, bAdmin: 404 });

/** Who is travelling: admin and finance (organisation), managers (their reporting line); not employees. Filled in once roles are known. */
const TRAVELLING_BASE = row(403, { admin: 200, finance: 200, bAdmin: 200, bFinance: 200, bManager: 200 });
const TRAVELLING: Row = { ...TRAVELLING_BASE };
/** A period away that is still ahead: required sign-in runs on the real calendar (D1). */
const AWAY = (() => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  return { startDate: day(7), endDate: day(8) };
})();
const deskParams = () => ({ params: Promise.resolve({ id: ids.paidBooking, key: ids.paidLeg }) });

/** The owner's own finished single trip: only the owner asks for a change; the administrator sees it but may not ask. */
const OWNER_REQUESTS = row(404, { owner: 200, admin: 403 });
const T = () => ids.trip;
const C = () => ids.claim;
/** The owner's cost centre (organisation A, in use). */
const CC = () => snapshot.users.find((user) => user.id === ids.owner)!.costCentreId;

const CASES: Case[] = [
  // Public or token-gated.
  { name: "GET /api/health", call: (c) => routes.health.GET(get("/api/health", c)), expect: PUBLIC() },
  { name: "GET /api/demo", call: () => routes.demo.GET(get("/api/demo")), expect: PUBLIC() },
  { name: "GET /api/auth/me", call: (c) => routes.me.GET(get("/api/auth/me", c)), expect: PUBLIC() },
  { name: "POST /api/auth/logout", call: (c) => routes.logout.POST(post("/api/auth/logout", {}, c)), expect: PUBLIC() },
  // Single sign-on is not configured here: the status says so, start and callback send everyone back with sso_off.
  { name: "GET /api/auth/oidc", call: (c) => routes.oidc.GET(get("/api/auth/oidc", c)), expect: PUBLIC() },
  { name: "GET /api/auth/oidc/start", call: (c) => routes.oidcStart.GET(get("/api/auth/oidc/start", c)), expect: PUBLIC(303) },
  { name: "GET /api/auth/oidc/callback", call: (c) => routes.oidcCallback.GET(get("/api/auth/oidc/callback?code=x&state=y", c)), expect: PUBLIC(303) },
  // Ends only the caller's own sessions (ended: 0 without one); never anybody else's.
  { name: "POST /api/auth/logout everywhere", call: (c) => routes.logout.POST(post("/api/auth/logout", { everywhere: true }, c)), expect: PUBLIC() },
  { name: "POST /api/auth/login (wrong password)", call: (c) => routes.login.POST(post("/api/auth/login", { email: "nobody@safiri.test", password: "not-the-password" }, c)), expect: PUBLIC(401) },
  { name: "POST /api/auth/set-password (unknown link)", call: (c) => routes.setPassword.POST(post("/api/auth/set-password", { token: "x".repeat(43), password: "a long enough passphrase 42" }, c)), expect: PUBLIC(400) },
  { name: "GET /api/collect/{token}", call: () => routes.collectToken.GET(get(`/api/collect/${ids.collectToken}`), params(ids.collectToken)), expect: PUBLIC() },
  { name: "GET /api/collect/{unknown token}", call: () => routes.collectToken.GET(get("/api/collect/nope"), params("nope")), expect: PUBLIC(404) },
  { name: "POST /api/collect/{token}/ocr", call: () => routes.collectOcr.POST(post(`/api/collect/${ids.collectToken}/ocr`, { image: "data:image/png;base64,AAAA" }), params(ids.collectToken)), expect: PUBLIC() },
  { name: "POST /api/collect/{unknown token}/submit", call: () => routes.collectSubmit.POST(post("/api/collect/nope/submit", { fields: {} }), params("nope")), expect: PUBLIC(404) },

  // Any signed-in person.
  { name: "GET /api/scenarios", call: (c) => routes.scenarios.GET(get("/api/scenarios", c)), expect: SIGNED_IN },
  { name: "GET /api/stages", call: (c) => routes.stages.GET(get("/api/stages", c)), expect: SIGNED_IN },
  { name: "GET /api/trips", call: (c) => routes.trips.GET(get("/api/trips", c)), expect: SIGNED_IN },
  { name: "GET /api/expenses", call: (c) => routes.expenses.GET(get("/api/expenses", c)), expect: SIGNED_IN },
  { name: "GET /api/inventory/flights", call: (c) => routes.flights.GET(get("/api/inventory/flights?from=JNB&to=CPT&pax=1", c)), expect: SIGNED_IN },
  { name: "GET /api/inventory/hotels", call: (c) => routes.hotels.GET(get("/api/inventory/hotels?city=Cape%20Town&nights=2", c)), expect: SIGNED_IN },
  { name: "POST /api/trips/start", call: (c) => routes.start.POST(post("/api/trips/start", { prompt: "Trip to Durban on 2026-10-01, back 2026-10-02" }, c)), expect: row(PASS) },

  // Group trip (organisation A, at its approval gate).
  { name: "GET /api/trips/{id}", call: (c) => routes.trip.GET(get(`/api/trips/${T()}`, c), params(T())), expect: TRIP_VIEW },
  { name: "GET /api/trips/{id}/export", call: (c) => routes.export.GET(get(`/api/trips/${T()}/export`, c), params(T())), expect: TRIP_VIEW },
  { name: "GET /api/trips/{id}/export?format=calendar", call: (c) => routes.export.GET(get(`/api/trips/${T()}/export?format=calendar`, c), params(T())), expect: TRIP_VIEW },
  { name: "GET /api/trips/{id}/cart", call: (c) => routes.cart.GET(get(`/api/trips/${T()}/cart`, c), params(T())), expect: TRIP_FULL() },
  { name: "GET /api/trips/{id}/collect", call: (c) => routes.collect.GET(get(`/api/trips/${T()}/collect`, c), params(T())), expect: TRIP_FULL() },
  { name: "GET /api/inventory/flights?tripId", call: (c) => routes.flights.GET(get(`/api/inventory/flights?from=JNB&to=CPT&pax=1&tripId=${T()}`, c)), expect: TRIP_SEARCH },
  { name: "GET /api/inventory/hotels?tripId", call: (c) => routes.hotels.GET(get(`/api/inventory/hotels?city=Cape%20Town&nights=2&tripId=${T()}`, c)), expect: TRIP_SEARCH },
  { name: "PUT /api/trips/{id}/cart", call: (c) => routes.cart.PUT(post(`/api/trips/${T()}/cart`, { kind: "flight", booking: { offerId: "OFR-none" } }, c, "PUT"), params(T())), expect: TRIP_OPERATE },
  { name: "POST /api/trips/{id}/clarify", call: (c) => routes.clarify.POST(post(`/api/trips/${T()}/clarify`, { reply: "Window seats, please" }, c), params(T())),
    // Past access control: the fixture trip is not waiting for an answer.
    expect: { ...TRIP_OPERATE, owner: 409, admin: 409 } },
  { name: "POST /api/trips/{id}/edit-brief", call: (c) => routes.editBrief.POST(post(`/api/trips/${T()}/edit-brief`, { brief: { purpose: "Client visit" } }, c), params(T())), expect: TRIP_OPERATE },
  { name: "POST /api/trips/{id}/retry-stage", call: (c) => routes.retryStage.POST(post(`/api/trips/${T()}/retry-stage`, {}, c), params(T())), expect: TRIP_OPERATE },
  { name: "POST /api/trips/{id}/collect", call: (c) => routes.collect.POST(post(`/api/trips/${T()}/collect`, {}, c), params(T())), expect: TRIP_OPERATE },
  { name: "POST /api/trips/{id}/start-expense", call: (c) => routes.startExpense.POST(post(`/api/trips/${T()}/start-expense`, {}, c), params(T())), expect: TRIP_OPERATE },
  {
    name: "POST /api/trips/{id}/advance approve (approval gate)",
    call: (c) => routes.advance.POST(post(`/api/trips/${T()}/advance`, { opKey: "approve", expectedStage: "approve" }, c), params(T())),
    // Only the recorded approver decides; nobody else in A, not even the owner or an administrator.
    expect: row(404, { manager: 200, owner: 403, admin: 403, traveller: 403 }),
  },
  // Change and cancellation of the owner's booked, paid single trip (R14): only the owner asks.
  { name: "POST /api/trips/{paid}/advance request-change", call: (c) => routes.advance.POST(post(`/api/trips/${ids.paidBooking}/advance`, { opKey: "request-change", args: { reason: "The client moved the meeting by a day", startDate: "2026-10-02", endDate: "2026-10-03" } }, c), params(ids.paidBooking)), expect: OWNER_REQUESTS },
  { name: "POST /api/trips/{paid}/advance request-cancellation", call: (c) => routes.advance.POST(post(`/api/trips/${ids.paidBooking}/advance`, { opKey: "request-cancellation", args: { reason: "The client cancelled the meeting" } }, c), params(ids.paidBooking)), expect: OWNER_REQUESTS },
  // A stale action is answered (409) before the access refusal, to full viewers only here; see the GAP test for traveller viewers.
  { name: "POST /api/trips/{paid}/advance stale expectedStage", call: (c) => routes.advance.POST(post(`/api/trips/${ids.paidBooking}/advance`, { opKey: "request-cancellation", expectedStage: "approve", args: { reason: "The client cancelled the meeting" } }, c), params(ids.paidBooking)), expect: row(404, { owner: 409, admin: 409 }) },
  {
    name: "POST /api/admin/trips/{id}/reassign",
    call: (c) => routes.reassign.POST(post(`/api/admin/trips/${T()}/reassign`, { toUserId: ids.admin, reason: "Approver on leave" }, c), params(T())),
    expect: ADMIN_A_RECORD(),
  },

  // Expense claim (organisation A, owned by the owner, the fellow traveller
  // listed on it): an expense claim is not an itinerary. Owner, finance and
  // admin of A; everyone else, the listed traveller included, gets 404.
  { name: "claim: GET /api/trips/{id}", call: (c) => routes.trip.GET(get(`/api/trips/${C()}`, c), params(C())), expect: CLAIM_VIEW() },
  { name: "claim: GET /api/trips/{id}/export", call: (c) => routes.export.GET(get(`/api/trips/${C()}/export`, c), params(C())), expect: CLAIM_VIEW() },
  { name: "claim: GET /api/trips/{id}/export?format=calendar", call: (c) => routes.export.GET(get(`/api/trips/${C()}/export?format=calendar`, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: GET /api/trips/{id}/cart", call: (c) => routes.cart.GET(get(`/api/trips/${C()}/cart`, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: GET /api/trips/{id}/collect", call: (c) => routes.collect.GET(get(`/api/trips/${C()}/collect`, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: GET /api/inventory/flights?tripId", call: (c) => routes.flights.GET(get(`/api/inventory/flights?from=JNB&to=CPT&pax=1&tripId=${C()}`, c)), expect: CLAIM_VIEW(PASS) },
  { name: "claim: GET /api/inventory/hotels?tripId", call: (c) => routes.hotels.GET(get(`/api/inventory/hotels?city=Cape%20Town&nights=2&tripId=${C()}`, c)), expect: CLAIM_VIEW(PASS) },
  { name: "claim: PUT /api/trips/{id}/cart", call: (c) => routes.cart.PUT(post(`/api/trips/${C()}/cart`, { kind: "flight", booking: { offerId: "OFR-none" } }, c, "PUT"), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/clarify", call: (c) => routes.clarify.POST(post(`/api/trips/${C()}/clarify`, { reply: "Window seats, please" }, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/edit-brief", call: (c) => routes.editBrief.POST(post(`/api/trips/${C()}/edit-brief`, { brief: { purpose: "Client visit" } }, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/retry-stage", call: (c) => routes.retryStage.POST(post(`/api/trips/${C()}/retry-stage`, {}, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/collect", call: (c) => routes.collect.POST(post(`/api/trips/${C()}/collect`, {}, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/start-expense", call: (c) => routes.startExpense.POST(post(`/api/trips/${C()}/start-expense`, {}, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/advance", call: (c) => routes.advance.POST(post(`/api/trips/${C()}/advance`, { opKey: "no-such-op" }, c), params(C())), expect: CLAIM_VIEW(PASS) },
  { name: "claim: POST /api/trips/{id}/advance (stale expectedStage)", call: (c) => routes.advance.POST(post(`/api/trips/${C()}/advance`, { opKey: "confirm", expectedStage: "plan" }, c), params(C())), expect: CLAIM_VIEW(409) },
  { name: "claim: GET /api/profile/readiness?tripId", call: (c) => routes.profileReadiness.GET(get(`/api/profile/readiness?tripId=${C()}`, c)), expect: CLAIM_VIEW(PASS) },
  { name: "claim: GET /api/expenses/receipts/{id} (as the listed traveller)", call: (c) => routes.receipt.GET(get(`/api/expenses/receipts/${ids.receipt}`, c), params(ids.receipt)), expect: RECEIPT_READ() },

  // Expense claim (organisation A, owned by the owner).
  { name: "GET /api/expenses?tripId", call: (c) => routes.expenses.GET(get(`/api/expenses?tripId=${ids.claim}`, c)), expect: SIGNED_IN },
  { name: "POST /api/expenses/review", call: (c) => routes.review.POST(post("/api/expenses/review", { receiptId: ids.receipt, action: "approve" }, c)), expect: CLAIM_DECIDE },
  { name: "POST /api/expenses/review request-info", call: (c) => routes.review.POST(post("/api/expenses/review", { receiptId: ids.receipt, action: "request-info", message: "Please attach the slip" }, c)), expect: CLAIM_DECIDE },
  { name: "POST /api/expenses/resolve", call: (c) => routes.resolve.POST(post("/api/expenses/resolve", { receiptId: ids.receipt, decision: "personal" }, c)), expect: CLAIM_DECIDE },
  { name: "POST /api/expenses/respond", call: (c) => routes.respond.POST(post("/api/expenses/respond", { receiptId: ids.awaitingReceipt, message: "Slip attached" }, c)), expect: CLAIM_RESPOND },

  {
    name: "POST /api/expenses/receipts",
    call: (c) => routes.receipts.POST(post("/api/expenses/receipts", {
      tripId: ids.claim, vendor: "Bootlegger Coffee", date: snapshot.receipts.find((receipt) => receipt.id === ids.receipt)!.date,
      amount: 86, currency: "ZAR", category: "meals", vatZar: 11.22,
    }, c)),
    expect: RECEIPT_READ(201),
  },
  {
    name: "POST /api/expenses/receipts/read",
    call: (c) => routes.receiptRead.POST(multipart("/api/expenses/receipts/read", { tripId: ids.claim },
      new File([new Uint8Array([...Buffer.from("%PDF-1.7\n"), 1, 2, 3, 4])], "receipt.pdf", { type: "application/pdf" }), c)),
    expect: RECEIPT_READ(200),
  },
  { name: "GET /api/expenses/receipts/{id}", call: (c) => routes.receipt.GET(get(`/api/expenses/receipts/${ids.receipt}`, c), params(ids.receipt)), expect: RECEIPT_READ() },
  // The claim is submitted: its receipts can no longer be changed (409) by anyone who may see them.
  { name: "PATCH /api/expenses/receipts/{id}", call: (c) => routes.receipt.PATCH(post(`/api/expenses/receipts/${ids.receipt}`, { description: "Team lunch" }, c, "PATCH"), params(ids.receipt)), expect: RECEIPT_READ(409) },
  { name: "DELETE /api/expenses/receipts/{id}", call: (c) => routes.receipt.DELETE(post(`/api/expenses/receipts/${ids.receipt}`, {}, c, "DELETE"), params(ids.receipt)), expect: RECEIPT_READ(409) },
  // The fixture receipt has no document: those who may see the receipt are told so, everyone else that there is no receipt.
  { name: "GET /api/expenses/receipts/{id}/file", call: (c) => routes.receiptFile.GET(get(`/api/expenses/receipts/${ids.receipt}/file`, c), params(ids.receipt)), expect: RECEIPT_READ(404) },

  // D4: a draft claim (not submitted) is the owner's alone; finance and admin see no receipt of it.
  { name: "draft: GET /api/trips/{id}", call: (c) => routes.trip.GET(get(`/api/trips/${ids.draft}`, c), params(ids.draft)), expect: row(404, { owner: 200, admin: 200 }) },
  { name: "draft: POST /api/trips/{id}/advance (finance cannot submit it)", call: (c) => routes.advance.POST(post(`/api/trips/${ids.draft}/advance`, { opKey: "review-flags", expectedStage: "match" }, c), params(ids.draft)), expect: row(404, { owner: 200, admin: 200 }) },
  { name: "draft: GET /api/expenses/receipts/{id}", call: (c) => routes.receipt.GET(get(`/api/expenses/receipts/${ids.draftReceipt}`, c), params(ids.draftReceipt)), expect: row(404, { owner: 200 }) },
  { name: "draft: PATCH /api/expenses/receipts/{id}", call: (c) => routes.receipt.PATCH(post(`/api/expenses/receipts/${ids.draftReceipt}`, { description: "Team lunch" }, c, "PATCH"), params(ids.draftReceipt)), expect: row(404, { owner: 200 }) },
  { name: "draft: POST /api/expenses/review", call: (c) => routes.review.POST(post("/api/expenses/review", { receiptId: ids.draftReceipt, action: "approve" }, c)), expect: row(404, { owner: 403 }) },
  { name: "draft: POST /api/expenses/resolve", call: (c) => routes.resolve.POST(post("/api/expenses/resolve", { receiptId: ids.draftReceipt, decision: "personal" }, c)), expect: row(404, { owner: 403 }) },
  {
    name: "draft: POST /api/expenses/receipts",
    call: (c) => routes.receipts.POST(post("/api/expenses/receipts", {
      tripId: ids.draft, vendor: "Bootlegger Coffee", date: snapshot.receipts.find((receipt) => receipt.id === ids.draftReceipt)!.date,
      amount: 86, currency: "ZAR", category: "meals", vatZar: 11.22,
    }, c)),
    expect: row(404, { owner: 201, admin: 403 }),
  },

  // Reports: finance and administrators, each on their own organisation.
  { name: "GET /api/reports/summary", call: (c) => routes.reports.GET(get("/api/reports/summary", c)), expect: row(403, { admin: 200, finance: 200, bAdmin: 200, bFinance: 200 }) },

  // Audit trail: compliance roles of each organisation.
  { name: "GET /api/audit", call: (c) => routes.audit.GET(get("/api/audit", c)), expect: row(403, { admin: 200, finance: 200, bAdmin: 200, bFinance: 200 }) },

  // Administration.
  { name: "GET /api/admin/users", call: (c) => routes.adminUsers.GET(get("/api/admin/users", c)), expect: ADMIN_OWN_ORG() },
  {
    name: "POST /api/admin/users (A cost centre)",
    call: (c) => routes.adminUsers.POST(post("/api/admin/users", {
      email: "new.person@safiri.test", firstName: "New", lastName: "Person", role: "employee", department: "Operations",
      costCentreId: snapshot.users.find((user) => user.id === "USR-sipho")!.costCentreId,
    }, c)),
    expect: ADMIN_OWN_ORG(201, 400),
  },
  { name: "GET /api/admin/users/{id}", call: (c) => routes.adminUser.GET(get(`/api/admin/users/${ids.owner}`, c), params(ids.owner)), expect: ADMIN_A_RECORD() },
  { name: "PATCH /api/admin/users/{id}", call: (c) => routes.adminUser.PATCH(post(`/api/admin/users/${ids.owner}`, { department: "Treasury" }, c, "PATCH"), params(ids.owner)), expect: ADMIN_A_RECORD() },
  { name: "POST /api/admin/users/{id}/deactivate", call: (c) => routes.deactivate.POST(post(`/api/admin/users/${ids.employee}/deactivate`, {}, c), params(ids.employee)), expect: ADMIN_A_RECORD() },
  { name: "POST /api/admin/users/{id}/reactivate", call: (c) => routes.reactivate.POST(post(`/api/admin/users/${ids.employee}/reactivate`, {}, c), params(ids.employee)), expect: ADMIN_A_RECORD(409) },
  { name: "POST /api/admin/users/{id}/invite", call: (c) => routes.invite.POST(post(`/api/admin/users/${ids.employee}/invite`, {}, c), params(ids.employee)), expect: ADMIN_A_RECORD(201) },
  { name: "GET /api/admin/hotel-caps", call: (c) => routes.hotelCaps.GET(get("/api/admin/hotel-caps", c)), expect: ADMIN_OWN_ORG() },
  { name: "PUT /api/admin/hotel-caps", call: (c) => routes.hotelCaps.PUT(post("/api/admin/hotel-caps", { defaultNightlyCapZar: 2400, seasons: [], cities: [] }, c, "PUT")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/destinations", call: (c) => routes.destinations.GET(get("/api/admin/destinations", c)), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/profile-requirement", call: (c) => routes.profileRequirement.GET(get("/api/admin/profile-requirement", c)), expect: ADMIN_OWN_ORG() },
  { name: "PUT /api/admin/profile-requirement", call: (c) => routes.profileRequirement.PUT(post("/api/admin/profile-requirement", { requireCompleteBeforeBooking: true }, c, "PUT")), expect: ADMIN_OWN_ORG() },
  { name: "PUT /api/admin/destinations", call: (c) => routes.destinations.PUT(post("/api/admin/destinations", { destinations: [{ code: "LOS", level: "advisory", note: "Check the travel advisory before booking." }] }, c, "PUT")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/approval-policy", call: (c) => routes.approvalPolicy.GET(get("/api/admin/approval-policy", c)), expect: ADMIN_OWN_ORG() },
  {
    name: "PATCH /api/admin/approval-policy (A person)",
    call: (c) => routes.approvalPolicy.PATCH(post("/api/admin/approval-policy", { financeApproverId: "USR-finance" }, c, "PATCH")),
    expect: ADMIN_OWN_ORG(200, 400),
  },
  // No rates are set in the fixture: those who may add lines are told so (409 no_rate), everyone else that there is no claim.
  { name: "POST /api/expenses/allowances", call: (c) => routes.allowances.POST(post("/api/expenses/allowances", { tripId: ids.claim, kind: "mileage", date: snapshot.receipts.find((receipt) => receipt.id === ids.receipt)!.date, distanceKm: 40, route: "Office → client", vehicle: "Own car" }, c)), expect: RECEIPT_READ(409) },
  { name: "GET /api/admin/allowances", call: (c) => routes.adminAllowances.GET(get("/api/admin/allowances", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/allowances", call: (c) => routes.adminAllowances.PATCH(post("/api/admin/allowances", { mileage: [{ effectiveFrom: "2026-03-01", ratePerKmZar: 4.5 }] }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/approval-sla", call: (c) => routes.approvalSla.GET(get("/api/admin/approval-sla", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/approval-sla", call: (c) => routes.approvalSla.PATCH(post("/api/admin/approval-sla", { workingHours: 16 }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  // Everyone signed in gets their own gates (often none); scope=org only for administrators.
  { name: "GET /api/approvals-inbox", call: (c) => routes.approvalsInbox.GET(get("/api/approvals-inbox", c)), expect: SIGNED_IN },
  { name: "GET /api/approvals-inbox?scope=org", call: (c) => routes.approvalsInbox.GET(get("/api/approvals-inbox?scope=org", c)), expect: ADMIN_OWN_ORG() },
  // Periods away: everyone signed in has their own; scope=org is for administrators.
  { name: "GET /api/approvals-inbox/out-of-office", call: (c) => routes.outOfOffice.GET(get("/api/approvals-inbox/out-of-office", c)), expect: SIGNED_IN },
  { name: "GET /api/approvals-inbox/out-of-office?scope=org", call: (c) => routes.outOfOffice.GET(get("/api/approvals-inbox/out-of-office?scope=org", c)), expect: ADMIN_OWN_ORG() },
  // Each caller sets their own period with the trip owner as stand-in: the owner cannot stand in for themself, and organisation B does not know them.
  {
    name: "POST /api/approvals-inbox/out-of-office",
    call: (c) => routes.outOfOffice.POST(post("/api/approvals-inbox/out-of-office", { standInId: ids.owner, ...AWAY }, c)),
    expect: row(201, { owner: 400, bEmployee: 400, bManager: 400, bFinance: 400, bAdmin: 400 }),
  },
  { name: "POST /api/approvals-inbox/out-of-office (for someone else)", call: (c) => routes.outOfOffice.POST(post("/api/approvals-inbox/out-of-office", { userId: ids.manager, standInId: ids.finance, ...AWAY }, c)), expect: row(403, { admin: 201, bAdmin: 404, manager: 201 }) },
  { name: "DELETE /api/approvals-inbox/out-of-office/{id}", call: (c) => routes.outOfOfficeId.DELETE(post("/api/approvals-inbox/out-of-office/OOO-none", {}, c, "DELETE"), params("OOO-none")), expect: row(404) },
  { name: "POST /api/admin/users/import (dry run)", call: (c) => routes.usersImport.POST(new Request("http://safiri.test/api/admin/users/import", { method: "POST", headers: { "content-type": "text/csv", ...(c ? { cookie: c } : {}) }, body: "email,first name,last name,role,department,cost centre,manager email\n" })), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/users/export", call: (c) => routes.usersExport.GET(get("/api/admin/users/export", c)), expect: ADMIN_OWN_ORG() },
  { name: "POST /api/admin/users/setup-links", call: (c) => routes.setupLinks.POST(post("/api/admin/users/setup-links", { userIds: [ids.owner] }, c)), expect: ADMIN_OWN_ORG(201, 200) },

  // Round 9: organisation identity, reference rates, cost centres, audit trail.
  { name: "GET /api/admin/organisation", call: (c) => routes.adminOrganisation.GET(get("/api/admin/organisation", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/organisation", call: (c) => routes.adminOrganisation.PATCH(post("/api/admin/organisation", { updatedAt: null, shortName: "Matrix" }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/fx-rates", call: (c) => routes.fxRates.GET(get("/api/admin/fx-rates", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/fx-rates", call: (c) => routes.fxRates.PATCH(post("/api/admin/fx-rates", { updatedAt: null, set: [{ currency: "USD", date: "2026-09-07", zarPerUnit: 18.05 }] }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/expenses/fx-rate", call: (c) => routes.fxRate.GET(get("/api/expenses/fx-rate?currency=USD&date=2026-09-08", c)), expect: SIGNED_IN },
  { name: "GET /api/admin/cost-centres", call: (c) => routes.costCentres.GET(get("/api/admin/cost-centres", c)), expect: ADMIN_OWN_ORG() },
  { name: "POST /api/admin/cost-centres", call: (c) => routes.costCentres.POST(post("/api/admin/cost-centres", { code: "MATRIX-1", budgetZarFy: 1000 }, c)), expect: ADMIN_OWN_ORG(201) },
  { name: "GET /api/admin/cost-centres/{id}", call: (c) => routes.costCentre.GET(get(`/api/admin/cost-centres/${CC()}`, c), params(CC())), expect: ADMIN_A_RECORD() },
  { name: "PATCH /api/admin/cost-centres/{id}", call: (c) => routes.costCentre.PATCH(post(`/api/admin/cost-centres/${CC()}`, { budgetZarFy: 5000 }, c, "PATCH"), params(CC())), expect: ADMIN_A_RECORD() },
  // Still used by people and trips: refused, never removed.
  { name: "DELETE /api/admin/cost-centres/{id}", call: (c) => routes.costCentre.DELETE(post(`/api/admin/cost-centres/${CC()}`, {}, c, "DELETE"), params(CC())), expect: ADMIN_A_RECORD(409) },
  { name: "GET /api/admin/audit", call: (c) => routes.adminAudit.GET(get("/api/admin/audit", c)), expect: row(403, { admin: 200, finance: 200, bAdmin: 200, bFinance: 200 }) },

  // Round 10: travel desk (administrators act as the desk; nobody else holds the grant here).
  { name: "GET /api/travel-desk/trips", call: (c) => routes.deskTrips.GET(get("/api/travel-desk/trips", c)), expect: row(403, { admin: 200, bAdmin: 200 }) },
  { name: "GET /api/travel-desk/trips/{id}", call: (c) => routes.deskTrip.GET(get(`/api/travel-desk/trips/${ids.paidBooking}`, c), params(ids.paidBooking)), expect: row(404, { owner: 200, admin: 200 }) },
  { name: "PATCH /api/travel-desk/trips/{id}/items/{key}", call: (c) => routes.deskItem.PATCH(post(`/api/travel-desk/trips/${ids.paidBooking}/items/x`, { supplierReference: "MATRIX1" }, c, "PATCH"), deskParams()), expect: ADMIN_A_RECORD() },
  // Nothing recorded yet: the desk gets "incomplete", never an issued ticket.
  { name: "POST /api/travel-desk/trips/{id}/items/{key}/issue", call: (c) => routes.deskIssue.POST(post(`/api/travel-desk/trips/${ids.paidBooking}/items/x/issue`, {}, c), deskParams()), expect: ADMIN_A_RECORD(409) },
  { name: "POST /api/travel-desk/trips/{id}/items/{key}/reopen", call: (c) => routes.deskReopen.POST(post(`/api/travel-desk/trips/${ids.paidBooking}/items/x/reopen`, { reason: "Wrong reference." }, c), deskParams()), expect: ADMIN_A_RECORD(409) },
  // No price waits for a decision: those who see the trip get 409 no_review.
  { name: "POST /api/travel-desk/trips/{id}/items/{key}/price-decision", call: (c) => routes.deskPrice.POST(post(`/api/travel-desk/trips/${ids.paidBooking}/items/x/price-decision`, { decision: "approve" }, c), deskParams()), expect: row(404, { owner: 409, admin: 409 }) },
  { name: "GET /api/travel-desk/trips/{id}/items/{key}/file", call: (c) => routes.deskFile.GET(get(`/api/travel-desk/trips/${ids.paidBooking}/items/x/file`, c), deskParams()), expect: row(404) },
  // Round 12: travellers' document details only with the travel-desk permission, which nobody holds here:
  // the administrator acting as the desk does not see them; another organisation gets 404.
  { name: "GET /api/travel-desk/trips/{id}/travellers", call: (c) => routes.deskTravellers.GET(get(`/api/travel-desk/trips/${ids.paidBooking}/travellers`, c), params(ids.paidBooking)), expect: row(403, { bEmployee: 404, bManager: 404, bFinance: 404, bAdmin: 404 }) },
  { name: "GET /api/travel-desk/price-reviews", call: (c) => routes.priceReviews.GET(get("/api/travel-desk/price-reviews", c)), expect: SIGNED_IN },
  { name: "GET /api/admin/fulfilment-tolerance", call: (c) => routes.tolerance.GET(get("/api/admin/fulfilment-tolerance", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/fulfilment-tolerance", call: (c) => routes.tolerance.PATCH(post("/api/admin/fulfilment-tolerance", { percent: 4 }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/pilot-readiness", call: (c) => routes.readiness.GET(get("/api/admin/pilot-readiness", c)), expect: ADMIN_OWN_ORG() },
  { name: "POST /api/admin/pilot-readiness/test-email", call: (c) => routes.testEmail.POST(post("/api/admin/pilot-readiness/test-email", {}, c)), expect: ADMIN_OWN_ORG(202) },
  { name: "GET /api/admin/sign-in", call: (c) => routes.signIn.GET(get("/api/admin/sign-in", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/sign-in", call: (c) => routes.signIn.PATCH(post("/api/admin/sign-in", { passwordSignIn: "allowed" }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  // Who is travelling: organisation-wide for admin and finance, the reporting line for managers.
  { name: "GET /api/travelling", call: (c) => routes.travelling.GET(get("/api/travelling?from=2026-01-01&to=2026-03-31", c)), expect: TRAVELLING },
  // The review page's people picker: anyone signed in, their own organisation only (the body is per organisation).
  { name: "GET /api/people", call: (c) => routes.people.GET(get("/api/people?q=a", c)), expect: row(200) },
  { name: "POST /api/feedback", call: (c) => routes.feedback.POST(post("/api/feedback", { page: "hub", text: "A matrix note." }, c)), expect: row(201) },
  { name: "GET /api/admin/feedback", call: (c) => routes.adminFeedback.GET(get("/api/admin/feedback", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/feedback/{id}", call: (c) => routes.adminFeedbackId.PATCH(post(`/api/admin/feedback/${ids.feedback}`, { handled: true }, c, "PATCH"), params(ids.feedback)), expect: ADMIN_A_RECORD() },
  { name: "GET /api/admin/approval-digest", call: (c) => routes.approvalDigest.GET(get("/api/admin/approval-digest", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/approval-digest", call: (c) => routes.approvalDigest.PATCH(post("/api/admin/approval-digest", { enabled: true }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/expense-rules", call: (c) => routes.expenseRules.GET(get("/api/admin/expense-rules", c)), expect: ADMIN_OWN_ORG() },
  { name: "PATCH /api/admin/expense-rules", call: (c) => routes.expenseRules.PATCH(post("/api/admin/expense-rules", { rules: { "missing-receipt": { enabled: false } } }, c, "PATCH")), expect: ADMIN_OWN_ORG() },
  { name: "GET /api/admin/notifications", call: (c) => routes.notifications.GET(get("/api/admin/notifications", c)), expect: ADMIN_OWN_ORG() },
  {
    name: "POST /api/admin/notifications/{id}/retry",
    call: (c) => routes.retryNotification.POST(post("/api/admin/notifications/NTF-matrix/retry", {}, c), params("NTF-matrix")),
    expect: ADMIN_A_RECORD(),
  },

  // Traveller profiles: everyone has their own; only an administrator of the
  // same organisation sees someone else's status (never the protected values).
  { name: "GET /api/profile", call: (c) => routes.profile.GET(get("/api/profile", c)), expect: SIGNED_IN },
  { name: "PUT /api/profile (preferences)", call: (c) => routes.profile.PUT(post("/api/profile", { seatPreference: "aisle", mealPreference: "vegetarian" }, c, "PUT")), expect: SIGNED_IN },
  {
    name: "PUT /api/profile (document, with notice accepted)",
    call: (c) => routes.profile.PUT(post("/api/profile", {
      acceptNotice: "2026-12-draft-1", document: { type: "passport", country: "ZAF", expiresOn: "2030-06-30", number: "A9876543" }, dateOfBirth: "1985-01-15",
    }, c, "PUT")),
    expect: SIGNED_IN,
  },
  // Only the traveller accepted the notice in the fixture.
  { name: "PUT /api/profile (date of birth, no notice)", call: (c) => routes.profile.PUT(post("/api/profile", { dateOfBirth: "1985-01-15" }, c, "PUT")), expect: row(409, { traveller: 200 }) },
  { name: "PUT /api/profile (actorId of someone else is ignored)", call: (c) => routes.profile.PUT(post("/api/profile", { actorId: "USR-sipho", mobile: "+27821234567" }, c, "PUT")), expect: SIGNED_IN },
  { name: "DELETE /api/profile/protected", call: (c) => routes.profileProtected.DELETE(new Request("http://safiri.test/api/profile/protected", { method: "DELETE", headers: c ? { cookie: c } : {} })), expect: SIGNED_IN },
  {
    name: "GET /api/profile/{traveller}",
    call: (c) => routes.profileUser.GET(get(`/api/profile/${ids.traveller}`, c), { params: Promise.resolve({ userId: ids.traveller }) }),
    expect: row(404, { traveller: 200, admin: 200, owner: 403, employee: 403, manager: 403, finance: 403 }),
  },
  { name: "GET /api/profile/preferences", call: (c) => routes.profilePreferences.GET(get("/api/profile/preferences", c)), expect: SIGNED_IN },
  { name: "PUT /api/profile/preferences", call: (c) => routes.profilePreferences.PUT(post("/api/profile/preferences", { firstRun: { employee: { dismissed: true } } }, c, "PUT")), expect: SIGNED_IN },
  { name: "GET /api/profile/readiness?tripId", call: (c) => routes.profileReadiness.GET(get(`/api/profile/readiness?tripId=${T()}`, c)), expect: TRIP_FULL() },
];

const passes = (status: number) => status < 500 && ![401, 403, 404].includes(status);

async function run(actor: Actor, call: Case["call"]): Promise<{ status: number; text: string }> {
  store.db.state = structuredClone(snapshot);
  limiter.resetLoginLimiter();
  const response = await call(cookies[actor]);
  const text = await response.text();
  bodies.push(text);
  return { status: response.status, text };
}

describe("access matrix (SAFIRI_AUTH_MODE=required)", () => {
  before(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  it("covers every route handler under app/api", async () => {
    const { readdir } = await import("node:fs/promises");
    const { join, relative } = await import("node:path");
    const root = join(process.cwd(), "app", "api");
    const found: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) await walk(join(dir, entry.name));
        else if (entry.name === "route.ts") found.push(`../app/api/${relative(root, dir)}/route`.replace(/\/\/+/g, "/"));
      }
    };
    await walk(root);
    const covered = new Set<string>(Object.values(ROUTE_FILES));
    assert.deepEqual(found.filter((file) => !covered.has(file)).sort(), [], "a new route needs rows in the access matrix");
  });

  for (const testCase of CASES) {
    it(testCase.name, async () => {
      const mismatches: string[] = [];
      for (const actor of ACTORS) {
        const expected = testCase.expect[actor];
        const { status, text } = await run(actor, testCase.call);
        const ok = expected === PASS ? passes(status) : status === expected;
        if (!ok) mismatches.push(`${actor}: expected ${expected}, got ${status} ${text.slice(0, 160)}`);
      }
      assert.deepEqual(mismatches, []);
    });
  }
});

describe("access matrix: what each caller sees", () => {
  before(() => { process.env.SAFIRI_AUTH_MODE = "required"; });

  const json = async (actor: Actor, req: (cookie: string | undefined) => Request, handler: (req: Request) => Promise<Response> | Response) => {
    const { status, text } = await run(actor, (cookie) => handler(req(cookie)));
    assert.equal(status, 200, `${actor}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as Record<string, unknown>;
  };

  it("trip list: only the people involved see the group trip, B sees none of A", async () => {
    const sees: Record<string, boolean> = {};
    for (const actor of ACTORS.filter((item) => item !== "anon")) {
      const body = await json(actor, (c) => get("/api/trips", c), routes.trips.GET);
      const trips = body.trips as Array<{ id: string; orgId?: string; view?: string }>;
      sees[actor] = trips.some((trip) => trip.id === ids.trip);
      if (actor.startsWith("b")) assert.equal(trips.some((trip) => snapshot.trips.find((t) => t.id === trip.id)?.orgId === ids.orgA), false, `${actor} sees no A trip`);
      if (actor === "traveller") assert.equal(trips.find((trip) => trip.id === ids.trip)?.view, "traveller", "money-free view");
    }
    assert.deepEqual(sees, {
      owner: true, employee: false, traveller: true, manager: true, finance: false, admin: true,
      bEmployee: false, bManager: false, bFinance: false, bAdmin: false,
    });
  });

  it("trip list: the claim reaches owner, finance and admin of A only, not the traveller listed on it", async () => {
    assert.ok(snapshot.trips.find((trip) => trip.id === ids.claim)!.travellerIds.includes(ids.traveller), "the traveller is listed on the claim");
    const sees: Record<string, boolean> = {};
    for (const actor of ACTORS.filter((item) => item !== "anon")) {
      const body = await json(actor, (c) => get("/api/trips", c), routes.trips.GET);
      sees[actor] = (body.trips as Array<{ id: string }>).some((trip) => trip.id === ids.claim);
    }
    assert.deepEqual(sees, {
      owner: true, employee: false, traveller: false, manager: false, finance: true, admin: true,
      bEmployee: false, bManager: false, bFinance: false, bAdmin: false,
    });
  });

  it("expense list: the claim's receipts reach owner, finance and admin of A only", async () => {
    const sees: Record<string, boolean> = {};
    for (const actor of ACTORS.filter((item) => item !== "anon")) {
      for (const path of ["/api/expenses", `/api/expenses?tripId=${ids.claim}`]) {
        const body = await json(actor, (c) => get(path, c), routes.expenses.GET);
        const receipts = body.receipts as Array<{ tripId: string }>;
        assert.equal(receipts.every((receipt) => snapshot.trips.find((trip) => trip.id === receipt.tripId)?.orgId === (actor.startsWith("b") ? ids.orgB : ids.orgA)), true, `${actor}: own organisation only`);
        const vat = body.vatInvoices as Array<{ receiptId: string }>;
        const visible = new Set(receipts.map((receipt) => (receipt as unknown as { id: string }).id));
        assert.equal(vat.every((invoice) => visible.has(invoice.receiptId)), true, `${actor}: VAT invoices only for visible receipts`);
        sees[actor] = receipts.some((receipt) => receipt.tripId === ids.claim);
      }
    }
    assert.deepEqual(sees, {
      owner: true, employee: false, traveller: false, manager: false, finance: true, admin: true,
      bEmployee: false, bManager: false, bFinance: false, bAdmin: false,
    });
  });

  it("audit trail and admin lists stay inside the caller's organisation", async () => {
    for (const actor of ["admin", "finance", "bAdmin", "bFinance"] as const) {
      const org = actor.startsWith("b") ? ids.orgB : ids.orgA;
      const audit = await json(actor, (c) => get("/api/audit", c), routes.audit.GET);
      const entries = (audit.entries ?? audit.audit ?? audit.log) as Array<{ orgId: string }>;
      assert.ok(Array.isArray(entries), `${actor}: audit entries listed (${Object.keys(audit).join(",")})`);
      assert.equal(entries.every((entry) => entry.orgId === org), true, `${actor}: own organisation's audit only`);
    }
    for (const actor of ["admin", "bAdmin"] as const) {
      const org = actor === "bAdmin" ? ids.orgB : ids.orgA;
      const users = (await json(actor, (c) => get("/api/admin/users?pageSize=100&status=all", c), routes.adminUsers.GET)).users as Array<{ id: string }>;
      assert.equal(users.every((user) => snapshot.users.find((u) => u.id === user.id)?.orgId === org), true, `${actor}: own people only`);
      const outbox = (await json(actor, (c) => get("/api/admin/notifications?pageSize=100", c), routes.notifications.GET)).notifications as Array<{ id: string }>;
      assert.equal(outbox.some((row) => row.id === "NTF-matrix"), actor === "admin", `${actor}: own outbox only`);
    }
  });

  it("an export for the traveller carries no amounts; the owner's does", async () => {
    const ownerText = (await run("owner", (c) => routes.export.GET(get(`/api/trips/${T()}/export`, c), params(T())))).text;
    const travellerText = (await run("traveller", (c) => routes.export.GET(get(`/api/trips/${T()}/export`, c), params(T())))).text;
    assert.match(ownerText, /total: ZAR \d/);
    assert.match(travellerText, /Cape Town/);
    assert.doesNotMatch(travellerText, /ZAR|total|R\s?\d/i);
  });

  it("start-expense in required mode makes a claim without sample receipts", async () => {
    const { status, text } = await run("owner", (c) => routes.startExpense.POST(post(`/api/trips/${ids.paidBooking}/start-expense`, {}, c), params(ids.paidBooking)));
    assert.equal(status, 200, text);
    const claim = (JSON.parse(text) as { trip: Trip }).trip;
    assert.equal(claim.sourceTripId, ids.paidBooking);
    assert.deepEqual(store.db.state.receipts.filter((receipt) => receipt.tripId === claim.id), [], "no fabricated receipts");
  });

  it("profiles: the document number reaches only its holder; the administrator's view is masked and audited", async () => {
    const userParams = { params: Promise.resolve({ userId: ids.traveller }) };
    const self = JSON.parse((await run("traveller", (c) => routes.profileUser.GET(get(`/api/profile/${ids.traveller}`, c), userParams))).text);
    assert.equal(self.profile.document.number, DOCUMENT_NUMBER);
    const { status, text } = await run("admin", (c) => routes.profileUser.GET(get(`/api/profile/${ids.traveller}`, c), userParams));
    assert.equal(status, 200);
    assert.doesNotMatch(text, /M123/, "no clear document number for the administrator");
    assert.doesNotMatch(text, /1990-04-02/, "no date of birth for the administrator");
    assert.equal(JSON.parse(text).profile.document.numberMasked, "•••• 4567");
    const reads = store.db.state.auditLog.filter((entry) => entry.action === "profile:read" && entry.subjectId === ids.traveller);
    assert.equal(reads.length, 1, "the administrator's read is in the trail");
    assert.equal(reads[0].actorId, ids.admin);
    const leak = new RegExp(`${DOCUMENT_NUMBER}|1990-04-02|sfe1\\.`);
    for (const actor of ACTORS) {
      for (const call of [
        (c?: string) => routes.trips.GET(get("/api/trips", c)),
        (c?: string) => routes.trip.GET(get(`/api/trips/${T()}`, c), params(T())),
        (c?: string) => routes.export.GET(get(`/api/trips/${T()}/export`, c), params(T())),
        (c?: string) => routes.collect.GET(get(`/api/trips/${T()}/collect`, c), params(T())),
        (c?: string) => routes.audit.GET(get("/api/audit", c)),
        (c?: string) => routes.adminUsers.GET(get("/api/admin/users?pageSize=100", c)),
        (c?: string) => routes.me.GET(get("/api/auth/me", c)),
        (c?: string) => routes.profileReadiness.GET(get(`/api/profile/readiness?tripId=${T()}`, c)),
      ]) {
        const answer = await run(actor, call);
        assert.doesNotMatch(answer.text, leak, `${actor}: no protected value or ciphertext in other routes`);
      }
    }
  });

  it("a stale action from the fellow traveller tells them nothing the traveller view hides", async () => {
    // The approver decides with a note that carries an amount.
    const approved = await run("manager", (c) => routes.advance.POST(post(`/api/trips/${T()}/advance`, { opKey: "approve", expectedStage: "approve", note: "Budget OK, R 29 860 approved" }, c), params(T())));
    assert.equal(approved.status, 200, approved.text);
    const response = await routes.advance.POST(post(`/api/trips/${T()}/advance`, { opKey: "approve", expectedStage: "approve" }, cookies.traveller), params(T()));
    const text = await response.text();
    bodies.push(text);
    assert.doesNotMatch(text, /29 860|Budget OK|approverName|approverId/, "no decision details for a traveller-only viewer");
    assert.equal(response.status, 403);
  });

  it("approvals inbox: the group trip's gate reaches its approver, and A's administrator with scope=org, nobody else", async () => {
    const sees: Record<string, boolean> = {};
    for (const actor of ACTORS.filter((item) => item !== "anon")) {
      const own = await json(actor, (c) => get("/api/approvals-inbox", c), routes.approvalsInbox.GET);
      const items = own.items as Array<{ tripId: string; approverId: string }>;
      assert.equal(items.every((item) => item.approverId === ids[actor]), true, `${actor}: own gates only`);
      sees[actor] = items.some((item) => item.tripId === ids.trip);
      // The traveller filter cannot widen the view.
      const filtered = await json(actor, (c) => get(`/api/approvals-inbox?traveller=${ids.traveller}`, c), routes.approvalsInbox.GET);
      assert.equal((filtered.items as Array<{ approverId: string }>).every((item) => item.approverId === ids[actor]), true, `${actor}: filter stays inside own gates`);
    }
    assert.deepEqual(sees, {
      owner: false, employee: false, traveller: false, manager: true, finance: false, admin: false,
      bEmployee: false, bManager: false, bFinance: false, bAdmin: false,
    });
    const orgA = (await json("admin", (c) => get("/api/approvals-inbox?scope=org", c), routes.approvalsInbox.GET)).items as Array<{ tripId: string }>;
    assert.ok(orgA.some((item) => item.tripId === ids.trip));
    const orgB = (await json("bAdmin", (c) => get("/api/approvals-inbox?scope=org", c), routes.approvalsInbox.GET)).items as Array<{ tripId: string }>;
    assert.equal(orgB.some((item) => snapshot.trips.find((trip) => trip.id === item.tripId)?.orgId === ids.orgA), false, "B's administrator sees none of A");
  });

  it("sign out everywhere touches only the caller's sessions", async () => {
    for (const actor of ACTORS.filter((item) => item !== "anon")) {
      const { status, text } = await run(actor, (c) => routes.logout.POST(post("/api/auth/logout", { everywhere: true }, c)));
      assert.equal(status, 200, text);
      const left = store.db.state.authSessions.map((session) => session.userId).sort();
      const expected = ACTORS.filter((item) => item !== "anon" && item !== actor).map((item) => ids[item]).sort();
      assert.deepEqual(left, expected, `${actor}: every other caller is still signed in`);
    }
  });

  it("/api/health shows store-wide counts to nobody when the store holds several organisations", async () => {
    for (const actor of ["employee", "admin", "bEmployee", "bAdmin"] as const) {
      const body = await json(actor, (c) => get("/api/health", c), routes.health.GET);
      assert.equal("counts" in body, false, `${actor} sees no store-wide counts`);
      assert.equal("notifications" in body, false, `${actor} sees no store-wide outbox`);
    }
  });
});
