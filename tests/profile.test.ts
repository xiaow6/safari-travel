/**
 * Traveller profiles: encryption at rest, consent, erasure, access trail,
 * collection-link write-back, booking readiness and /api/auth/me additions.
 * Real route handlers, in-memory store, network blocked, random test keys.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let sessionLib: typeof import("../lib/auth/session");
let crypto: typeof import("../lib/profile/crypto");
let profileLib: typeof import("../lib/profile");
let rotate: typeof import("../lib/profile/rotate");
let seed: typeof import("../lib/seed/seed").seed;
let SCENARIOS: typeof import("../lib/pipeline/scenarios").SCENARIOS;
const r: Record<string, Record<string, (req: Request, ctx?: unknown) => Promise<Response> | Response>> = {};

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("hex");
const NUMBER = "P7654321";
const DOB = "1988-07-19";
const CONTACT = { name: "Thandi Kumalo", relationship: "Sister", phone: "+27825550101" };
const SECRETS = [NUMBER, DOB, CONTACT.name, CONTACT.phone];
/** Everything that went to the console while these tests ran. */
const consoleLines: string[] = [];
const originalConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };
const bodies: string[] = [];

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("profile tests attempted a network request");
  };
  for (const level of ["log", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { consoleLines.push(args.map(String).join(" ")); };
  }
  store = await import("../lib/db/store");
  sessionLib = await import("../lib/auth/session");
  crypto = await import("../lib/profile/crypto");
  profileLib = await import("../lib/profile");
  rotate = await import("../lib/profile/rotate");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS } = await import("../lib/pipeline/scenarios"));
  const files = {
    profile: "../app/api/profile/route",
    erase: "../app/api/profile/protected/route",
    profileUser: "../app/api/profile/[userId]/route",
    readiness: "../app/api/profile/readiness/route",
    preferences: "../app/api/profile/preferences/route",
    me: "../app/api/auth/me/route",
    start: "../app/api/trips/start/route",
    collect: "../app/api/trips/[id]/collect/route",
    collectToken: "../app/api/collect/[token]/route",
    ocr: "../app/api/collect/[token]/ocr/route",
    submit: "../app/api/collect/[token]/submit/route",
    audit: "../app/api/audit/route",
  };
  for (const [key, file] of Object.entries(files)) r[key] = await import(file);
});

beforeEach(() => {
  process.env.SAFIRI_AUTH_MODE = "required";
  process.env.SAFIRI_DATA_KEY = KEY_A;
  delete process.env.SAFIRI_DATA_KEYS_PREVIOUS;
  seed(42);
  store.db.bootstrapped = true;
});

after(() => {
  globalThis.fetch = originalFetch;
  Object.assign(console, originalConsole);
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_DATA_KEY;
  assert.equal(networkCalls, 0, "no network requests");
  const leak = new RegExp(SECRETS.map((value) => value.replace(/[+]/g, "\\+")).join("|"));
  assert.doesNotMatch(consoleLines.join("\n"), leak, "no protected value was logged");
});

const userOf = (id: string) => store.db.state.users.find((user) => user.id === id)!;
const userParams = (userId: string) => ({ params: Promise.resolve({ userId }) });
const tokenParams = (token: string) => ({ params: Promise.resolve({ token, id: token }) });

async function cookieFor(userId: string): Promise<string> {
  const { token } = await store.db.tx(() => sessionLib.createSession(userId));
  return `${sessionLib.SESSION_COOKIE}=${token}`;
}

function req(path: string, opts: { cookie?: string; method?: string; body?: unknown } = {}): Request {
  return new Request(`http://safiri.test${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

async function call(response: Response | Promise<Response>) {
  const res = await response;
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, body: JSON.parse(text) as Record<string, any>, text };
}

const putProfile = (cookie: string, body: Record<string, unknown>) => call(r.profile.PUT(req("/api/profile", { cookie, method: "PUT", body })));
const getProfile = (cookie: string) => call(r.profile.GET(req("/api/profile", { cookie })));
const FULL = {
  acceptNotice: "2026-12-draft-1",
  legalName: { givenNames: "Sipho Andile", surname: "Dlamini" },
  document: { type: "passport", country: "zaf", expiresOn: "2032-03-31", number: "p 7654321" },
  dateOfBirth: DOB,
  nationality: "ZAF",
  mobile: "+27 82 555 0100",
  emergencyContact: CONTACT,
  seatPreference: "window",
  mealPreference: "halal",
  frequentFlyer: [{ airline: "sa", number: "VOY123456" }],
};

describe("encryption", () => {
  it("AES-GCM envelopes carry the key id, use a fresh IV and are bound to person and field", () => {
    const one = crypto.encryptField("USR-a", "dateOfBirth", DOB);
    const two = crypto.encryptField("USR-a", "dateOfBirth", DOB);
    assert.match(one, /^sfe1\.[0-9a-f]{12}\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/);
    assert.notEqual(one, two, "a fresh IV every time");
    assert.ok(!one.includes(DOB) && !Buffer.from(one.split(".")[3], "base64url").toString().includes(DOB));
    assert.equal(crypto.decryptField("USR-a", "dateOfBirth", one), DOB);
    assert.throws(() => crypto.decryptField("USR-b", "dateOfBirth", one), crypto.DecryptError, "copied onto another person");
    assert.throws(() => crypto.decryptField("USR-a", "document.number", one), crypto.DecryptError, "moved to another field");
    const parts = one.split(".");
    const flipped = Buffer.from(parts[3], "base64url");
    flipped[0] ^= 1;
    assert.throws(() => crypto.decryptField("USR-a", "dateOfBirth", [...parts.slice(0, 3), flipped.toString("base64url"), parts[4]].join(".")), crypto.DecryptError, "tampered");
  });

  it("refuses a malformed key, and stores nothing protected without one in required mode", async () => {
    process.env.SAFIRI_DATA_KEY = "too-short";
    assert.throws(() => crypto.encryptField("USR-a", "dateOfBirth", DOB), /SAFIRI_DATA_KEY must be 32 random bytes/);
    delete process.env.SAFIRI_DATA_KEY;
    assert.deepEqual(crypto.dataKeyStatus(), { available: false, keyId: null, development: false });
    const sipho = await cookieFor("USR-sipho");
    const refused = await putProfile(sipho, { acceptNotice: "2026-12-draft-1", dateOfBirth: DOB });
    assert.equal(refused.status, 503);
    assert.equal(refused.body.code, "data_key_missing");
    assert.match(refused.body.error, /SAFIRI_DATA_KEY is not set/);
    assert.equal(userOf("USR-sipho").profile, undefined, "nothing stored, not even the consent");
    assert.equal((await putProfile(sipho, { seatPreference: "aisle" })).status, 200, "unprotected fields still save");
    assert.equal((await getProfile(sipho)).body.dataKey.available, false);
  });

  it("demo sign-in mode uses the labelled development key, which real sign-in will not read", () => {
    process.env.SAFIRI_AUTH_MODE = "demo";
    delete process.env.SAFIRI_DATA_KEY;
    assert.deepEqual(crypto.dataKeyStatus(), { available: true, keyId: "dev-not-secret", development: true });
    const envelope = crypto.encryptField("USR-a", "dateOfBirth", DOB);
    assert.equal(crypto.envelopeKeyId(envelope), "dev-not-secret");
    process.env.SAFIRI_AUTH_MODE = "required";
    process.env.SAFIRI_DATA_KEY = KEY_A;
    assert.throws(() => crypto.decryptField("USR-a", "dateOfBirth", envelope), /demonstration key/);
  });

  it("rotation: old key kept for decryption, re-encryption moves every value to the new key", async () => {
    const sipho = await cookieFor("USR-sipho");
    assert.equal((await putProfile(sipho, FULL)).status, 200);
    const oldId = crypto.envelopeKeyId(userOf("USR-sipho").profile!.dateOfBirthEnc!);

    process.env.SAFIRI_DATA_KEY = KEY_B;
    assert.deepEqual((await getProfile(sipho)).body.profile.unreadable.sort(), ["dateOfBirth", "document.number", "emergencyContact"], "old values unreadable without the old key");
    process.env.SAFIRI_DATA_KEYS_PREVIOUS = KEY_A;
    assert.equal((await getProfile(sipho)).body.profile.document.number, NUMBER, "readable with the old key listed");

    const result = await store.db.tx(() => rotate.reencryptProfiles());
    assert.equal(result.reencrypted, 3);
    assert.equal(result.unreadable, 0);
    const profile = userOf("USR-sipho").profile!;
    assert.notEqual(crypto.envelopeKeyId(profile.dateOfBirthEnc!), oldId);
    assert.equal(userOf("USR-sipho").passportEnc, profile.document!.numberEnc, "the passport marker follows");
    delete process.env.SAFIRI_DATA_KEYS_PREVIOUS;
    const after = (await getProfile(sipho)).body.profile;
    assert.deepEqual([after.document.number, after.dateOfBirth, after.emergencyContact], [NUMBER, DOB, CONTACT]);
    assert.ok(store.db.state.auditLog.some((entry) => entry.action === "profile:reencrypt" && entry.subjectId === "USR-sipho"));
    assert.equal((await store.db.tx(() => rotate.reencryptProfiles())).reencrypted, 0, "idempotent");
  });
});

describe("own profile: consent, storage, erasure", () => {
  it("stores protected fields only after the notice is accepted, encrypted, and shows them only to the person", async () => {
    const sipho = await cookieFor("USR-sipho");
    const empty = await getProfile(sipho);
    assert.equal(empty.status, 200);
    assert.equal(empty.body.profile.complete, false);
    assert.equal(empty.body.notice.version, "2026-12-draft-1");
    assert.match(empty.body.notice.reviewStatus, /to be reviewed by counsel/);

    const { acceptNotice: _accept, ...withoutConsent } = FULL;
    const refused = await putProfile(sipho, withoutConsent);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "consent_required");
    assert.equal(userOf("USR-sipho").profile, undefined, "nothing of the request was stored");
    assert.equal((await putProfile(sipho, { ...FULL, acceptNotice: "2025-old" })).status, 400);

    const saved = await putProfile(sipho, FULL);
    assert.equal(saved.status, 200, saved.text);
    const view = saved.body.profile;
    assert.deepEqual(view.document, { type: "passport", country: "ZAF", expiresOn: "2032-03-31", number: NUMBER, numberMasked: "•••• 4321" });
    assert.equal(view.dateOfBirth, DOB);
    assert.deepEqual(view.emergencyContact, CONTACT);
    assert.equal(view.mobile, "+27825550100");
    assert.deepEqual(view.frequentFlyer, [{ airline: "SA", number: "VOY123456" }]);
    assert.equal(view.complete, true);
    assert.equal(view.consent.current, true);

    const stored = JSON.stringify(store.db.state.users);
    for (const secret of SECRETS) assert.ok(!stored.includes(secret), `${secret} is not stored in clear`);
    assert.equal(userOf("USR-sipho").passportEnc, userOf("USR-sipho").profile!.document!.numberEnc);

    const update = store.db.state.auditLog.filter((entry) => entry.action === "profile:update" && entry.subjectId === "USR-sipho");
    assert.equal(update.length, 1);
    assert.deepEqual(update[0].payload.protectedFields, ["document.number", "dateOfBirth", "emergencyContact"]);
    assert.equal(update[0].payload.noticeAccepted, "2026-12-draft-1");
    assert.equal(update[0].actorId, "USR-sipho");
  });

  it("validates every field and refuses unknown ones", async () => {
    const sipho = await cookieFor("USR-sipho");
    for (const [body, field] of [
      [{ unknown: 1 }, "profile"],
      [{ nationality: "ZA" }, "nationality"],
      [{ mobile: "0821234567" }, "mobile"],
      [{ dateOfBirth: "2999-01-01" }, "dateOfBirth"],
      [{ dateOfBirth: "1990-02-30" }, "dateOfBirth"],
      [{ document: { type: "visa", country: "ZAF", expiresOn: "2030-01-01", number: "A12345" } }, "document.type"],
      [{ document: { type: "passport", country: "ZAF", expiresOn: "2030-01-01" } }, "document.number"],
      [{ frequentFlyer: [{ airline: "SA", number: "1234" }, { airline: "SA", number: "5678" }] }, "frequentFlyer"],
      [{ legalName: { givenNames: "A", surname: "B\u0000" } }, "legalName.surname"],
    ] as const) {
      const result = await putProfile(sipho, { acceptNotice: "2026-12-draft-1", ...body });
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.body.field, field, JSON.stringify(body));
    }
  });

  it("a document can be updated without re-entering its number; null clears a field", async () => {
    const sipho = await cookieFor("USR-sipho");
    await putProfile(sipho, FULL);
    const before = userOf("USR-sipho").profile!.document!.numberEnc;
    const renewed = await putProfile(sipho, { document: { type: "passport", country: "ZAF", expiresOn: "2036-01-01" } });
    assert.equal(renewed.status, 200);
    assert.equal(userOf("USR-sipho").profile!.document!.numberEnc, before);
    assert.equal(renewed.body.profile.document.number, NUMBER);
    assert.deepEqual(renewed.body.changed, ["document"]);
    const cleared = await putProfile(sipho, { mobile: null, emergencyContact: null });
    assert.equal(cleared.body.profile.mobile, null);
    assert.equal(cleared.body.profile.emergencyContact, null);
  });

  it("erasure removes the protected fields and their collection copies, withdraws consent and is audited", async () => {
    const sipho = await cookieFor("USR-sipho");
    await putProfile(sipho, FULL);
    store.db.state.collectionSessions.push({ token: "tok-sipho", tripId: "TRIP-x", travellerId: "USR-sipho", status: "collected", createdAt: "", updatedAt: "", extracted: { passportNumber: NUMBER, dateOfBirth: DOB, surname: "DLAMINI" } });
    const erased = await call(r.erase.DELETE(req("/api/profile/protected", { cookie: sipho, method: "DELETE" })));
    assert.equal(erased.status, 200);
    assert.deepEqual(erased.body.erased, ["document", "document.number", "dateOfBirth", "emergencyContact"]);
    assert.equal(erased.body.profile.document, null);
    assert.equal(erased.body.profile.dateOfBirth, null);
    assert.equal(erased.body.profile.consent.current, false);
    assert.equal(erased.body.profile.mobile, "+27825550100", "unprotected details stay");
    const user = userOf("USR-sipho");
    assert.equal(user.passportEnc, undefined);
    assert.ok(!JSON.stringify(user).includes("sfe1."), "no ciphertext left");
    assert.deepEqual(store.db.state.collectionSessions.find((s) => s.token === "tok-sipho")!.extracted, { surname: "DLAMINI" });
    const entry = store.db.state.auditLog.find((item) => item.action === "profile:erase-protected")!;
    assert.equal(entry.payload.consentWithdrawn, true);
    assert.equal((await putProfile(sipho, { dateOfBirth: DOB })).status, 409, "storing again asks for the notice again");
  });
});

describe("someone else's profile", () => {
  async function adminOfA(): Promise<User> {
    const admin: User = { ...structuredClone(userOf("USR-finance")), id: "USR-profile-admin", email: "profile-admin@safiri.test", role: "admin" };
    store.db.state.users.push(admin);
    return admin;
  }

  it("an administrator sees completeness and a masked number, audited; colleagues and other organisations see nothing", async () => {
    await putProfile(await cookieFor("USR-sipho"), FULL);
    const admin = await adminOfA();
    const answer = await call(r.profileUser.GET(req("/api/profile/USR-sipho", { cookie: await cookieFor(admin.id) }), userParams("USR-sipho")));
    assert.equal(answer.status, 200);
    for (const secret of SECRETS) assert.ok(!answer.text.includes(secret), `admin view has no ${secret}`);
    assert.equal(answer.body.profile.document.numberMasked, "•••• 4321");
    assert.equal(answer.body.profile.complete, true);
    assert.equal(answer.body.profile.hasEmergencyContact, true);
    const read = store.db.state.auditLog.filter((entry) => entry.action === "profile:read");
    assert.equal(read.length, 1);
    assert.equal(read[0].actorId, admin.id);
    assert.equal(read[0].subjectId, "USR-sipho");
    assert.deepEqual(read[0].payload.fields, ["document.number:masked", "dateOfBirth:presence", "emergencyContact:presence"]);

    const manager = await call(r.profileUser.GET(req("/api/profile/USR-sipho", { cookie: await cookieFor("USR-tshabalala") }), userParams("USR-sipho")));
    assert.equal(manager.status, 403, "even the person's manager");
    const self = await call(r.profileUser.GET(req("/api/profile/USR-sipho", { cookie: await cookieFor("USR-sipho") }), userParams("USR-sipho")));
    assert.equal(self.body.profile.document.number, NUMBER);
    assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "profile:read").length, 1, "the person's own reads are not trail entries");
    const { createOrg } = await import("../scripts/create-org");
    const other = await createOrg({ name: "Profile Other Org", country: "KE" });
    store.db.state.users.push({ ...structuredClone(admin), id: "USR-other-admin", email: "other@profile.test", orgId: other.organization.id, costCentreId: other.costCentre.id });
    assert.equal((await call(r.profileUser.GET(req("/api/profile/USR-sipho", { cookie: await cookieFor("USR-other-admin") }), userParams("USR-sipho")))).status, 404);
    assert.equal((await call(r.profileUser.GET(req("/api/profile/USR-sipho"), userParams("USR-sipho")))).status, 401);
  });

  it("no protected value or ciphertext reaches the audit log, the e-mail outbox or the audit route", async () => {
    await putProfile(await cookieFor("USR-sipho"), FULL);
    const admin = await adminOfA();
    await call(r.profileUser.GET(req("/api/profile/USR-sipho", { cookie: await cookieFor(admin.id) }), userParams("USR-sipho")));
    const everything = JSON.stringify({ audit: store.db.state.auditLog, outbox: store.db.state.notificationOutbox });
    for (const secret of [...SECRETS, "sfe1."]) assert.ok(!everything.includes(secret), `${secret} absent`);
    const audit = await call(r.audit.GET(req("/api/audit", { cookie: await cookieFor(admin.id) })));
    assert.equal(audit.status, 200);
    for (const secret of [...SECRETS, "sfe1."]) assert.ok(!audit.text.includes(secret));
  });
});

describe("booking use", () => {
  async function groupTrip(): Promise<Trip> {
    const fixture = SCENARIOS.find((scenario) => scenario.id === "03")!;
    const started = await call(r.start.POST(req("/api/trips/start", { cookie: await cookieFor("USR-sipho"), body: { prompt: fixture.seedPrompt, pipeline: "booking", tripSeed: structuredClone(fixture.seedTrip) } })));
    assert.equal(started.status, 200, started.text);
    return started.body.trip as Trip;
  }

  it("travellersReadyForBooking says who is ready and what is missing, never a protected value", async () => {
    const trip = await groupTrip();
    let readiness = profileLib.travellersReadyForBooking(trip);
    assert.equal(readiness.ready, false);
    assert.deepEqual(readiness.travellers[0].missing, ["legal-name", "travel-document", "date-of-birth", "nationality"]);

    await putProfile(await cookieFor("USR-sipho"), FULL);
    readiness = profileLib.travellersReadyForBooking(trip);
    const sipho = readiness.travellers.find((traveller) => traveller.travellerId === "USR-sipho")!;
    assert.deepEqual(sipho, {
      travellerId: "USR-sipho", name: "Sipho Andile Dlamini", ready: true, missing: [],
      seatPreference: "window", mealPreference: "halal", frequentFlyer: [{ airline: "SA", number: "VOY123456" }],
    });
    for (const secret of [...SECRETS, "sfe1."]) assert.ok(!JSON.stringify(readiness).includes(secret));

    await putProfile(await cookieFor("USR-sipho"), { document: { type: "passport", country: "ZAF", expiresOn: trip.startDate.slice(0, 10) } });
    const expiring = profileLib.travellersReadyForBooking(trip).travellers.find((traveller) => traveller.travellerId === "USR-sipho")!;
    assert.deepEqual(expiring.missing, ["document-expired"], "the document must be valid through the return day");

    const route = await call(r.readiness.GET(req(`/api/profile/readiness?tripId=${trip.id}`, { cookie: await cookieFor("USR-sipho") })));
    assert.equal(route.status, 200);
    assert.equal(route.body.travellers.length, 5);
    const fellow = trip.travellerIds.find((id) => id !== "USR-sipho" && userOf(id).role === "employee")!;
    assert.equal((await call(r.readiness.GET(req(`/api/profile/readiness?tripId=${trip.id}`, { cookie: await cookieFor(fellow) })))).status, 403);
  });

  it("bookingIdentityFor decrypts for a reservation integration and leaves a trail entry", async () => {
    const trip = await groupTrip();
    assert.throws(() => profileLib.bookingIdentityFor(trip, "USR-sipho", "SYSTEM", "reservation"), /not complete/);
    await putProfile(await cookieFor("USR-sipho"), FULL);
    const identity = await store.db.tx(() => profileLib.bookingIdentityFor(trip, "USR-sipho", "SYSTEM", "reservation"));
    assert.equal(identity.document.number, NUMBER);
    assert.equal(identity.dateOfBirth, DOB);
    const entry = store.db.state.auditLog.find((item) => item.action === "profile:read" && item.payload.purpose === "reservation")!;
    assert.deepEqual(entry.payload, { purpose: "reservation", tripId: trip.id, fields: ["document.number", "dateOfBirth"] });
    assert.throws(() => profileLib.bookingIdentityFor(trip, "USR-mandla", "SYSTEM", "reservation"), /Not a traveller/);
  });

  it("the collection link writes to the traveller's own profile after the notice, and keeps only a masked number", async () => {
    const trip = await groupTrip();
    const opened = await call(r.collect.POST(req(`/api/trips/${trip.id}/collect`, { cookie: await cookieFor("USR-sipho"), body: {} }), { params: Promise.resolve({ id: trip.id }) }));
    assert.equal(opened.status, 200, opened.text);
    const session = store.db.state.collectionSessions.find((item) => item.tripId === trip.id && item.travellerId !== "USR-sipho")!;
    const context = await call(r.collectToken.GET(req(`/api/collect/${session.token}`), tokenParams(session.token)));
    assert.equal(context.body.context.consentRequired, true);
    assert.equal(context.body.context.privacyNotice.version, "2026-12-draft-1");

    const scanned = await call(r.ocr.POST(req(`/api/collect/${session.token}/ocr`, { body: { image: "data:image/png;base64,AAAA" } }), tokenParams(session.token)));
    const fields = scanned.body.extracted;
    const refused = await call(r.submit.POST(req(`/api/collect/${session.token}/submit`, { body: { fields } }), tokenParams(session.token)));
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "consent_required");
    assert.notEqual(store.db.state.collectionSessions.find((item) => item.token === session.token)!.status, "collected");
    assert.equal(userOf(session.travellerId).profile, undefined);

    const saved = await call(r.submit.POST(req(`/api/collect/${session.token}/submit`, { body: { fields, acceptNotice: "2026-12-draft-1", seatPreference: "aisle" } }), tokenParams(session.token)));
    assert.equal(saved.status, 200, saved.text);
    const traveller = userOf(session.travellerId);
    const own = await getProfile(await cookieFor(traveller.id));
    assert.equal(own.body.profile.document.number, fields.passportNumber);
    assert.equal(own.body.profile.dateOfBirth, fields.dateOfBirth);
    assert.equal(own.body.profile.legalName.surname, fields.surname);
    const record = store.db.state.collectionSessions.find((item) => item.token === session.token)!;
    assert.equal(record.status, "collected");
    assert.equal(record.extracted!.passportNumber, `•••• ${fields.passportNumber.replace(/-/g, "").slice(-4)}`);
    assert.equal(record.extracted!.dateOfBirth, undefined);
    assert.ok(!JSON.stringify(store.db.state).includes(fields.passportNumber), "the number is nowhere in clear");
    const update = store.db.state.auditLog.find((entry) => entry.action === "profile:update" && entry.subjectId === traveller.id)!;
    assert.equal(update.payload.via, "collection-link");

    const next = store.db.state.collectionSessions.find((item) => item.tripId === trip.id && item.travellerId !== "USR-sipho" && item.token !== session.token)!;
    userOf(next.travellerId).deactivatedAt = new Date().toISOString();
    assert.equal((await call(r.submit.POST(req(`/api/collect/${next.token}/submit`, { body: { fields, acceptNotice: "2026-12-draft-1" } }), tokenParams(next.token)))).status, 404, "a deactivated person's link writes nothing");
  });
});

describe("collection residue", () => {
  async function openLink(): Promise<{ trip: Trip; token: string; travellerId: string }> {
    const fixture = SCENARIOS.find((scenario) => scenario.id === "03")!;
    const started = await call(r.start.POST(req("/api/trips/start", { cookie: await cookieFor("USR-sipho"), body: { prompt: fixture.seedPrompt, pipeline: "booking", tripSeed: structuredClone(fixture.seedTrip) } })));
    const trip = started.body.trip as Trip;
    const opened = await call(r.collect.POST(req(`/api/trips/${trip.id}/collect`, { cookie: await cookieFor("USR-sipho"), body: {} }), { params: Promise.resolve({ id: trip.id }) }));
    assert.equal(opened.status, 200, opened.text);
    const session = store.db.state.collectionSessions.find((item) => item.tripId === trip.id && item.travellerId !== "USR-sipho" && item.status === "pending")!;
    return { trip, token: session.token, travellerId: session.travellerId };
  }
  const record = (token: string) => store.db.state.collectionSessions.find((item) => item.token === token)!;
  const scan = (token: string) => call(r.ocr.POST(req(`/api/collect/${token}/ocr`, { body: { image: "data:image/png;base64,AAAA" } }), tokenParams(token)));

  it("scanned fields wait encrypted until submit; the link holder still sees them for review", async () => {
    const { token } = await openLink();
    const scanned = await scan(token);
    assert.equal(scanned.status, 200, scanned.text);
    const fields = scanned.body.extracted;
    assert.equal(record(token).status, "review");
    assert.equal(record(token).extracted, undefined, "nothing in clear on the record");
    assert.match(record(token).extractedEnc!, /^sfe1\./);
    assert.ok(!JSON.stringify(store.db.state).includes(fields.passportNumber), "the number is nowhere in clear before submit");
    assert.ok(!JSON.stringify(store.db.state.collectionSessions).includes(fields.dateOfBirth));
    const reopened = await call(r.collectToken.GET(req(`/api/collect/${token}`), tokenParams(token)));
    assert.deepEqual(reopened.body.context.extracted, fields, "a reload of the page restores the fields");

    const saved = await call(r.submit.POST(req(`/api/collect/${token}/submit`, { body: { fields, acceptNotice: "2026-12-draft-1" } }), tokenParams(token)));
    assert.equal(saved.status, 200, saved.text);
    assert.equal(record(token).extractedEnc, undefined, "the encrypted copy goes on submit");
  });

  it("without a data key nothing scanned is kept; the page still has the fields from the scan answer", async () => {
    const { token } = await openLink();
    delete process.env.SAFIRI_DATA_KEY;
    const scanned = await scan(token);
    assert.equal(scanned.status, 200, scanned.text);
    assert.ok(scanned.body.extracted.passportNumber);
    assert.equal(record(token).extracted, undefined);
    assert.equal(record(token).extractedEnc, undefined);
  });

  it("a scan left unconfirmed for over 24 hours is cleared on next access and the link starts again", async () => {
    const { trip, token } = await openLink();
    await scan(token);
    record(token).updatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    // The organizer's dashboard already reads it as pending.
    const board = await call(r.collect.GET(req(`/api/trips/${trip.id}/collect`, { cookie: await cookieFor("USR-sipho") }), { params: Promise.resolve({ id: trip.id }) }));
    assert.equal(board.body.sessions.find((s: { token: string }) => s.token === token).status, "pending");
    assert.ok(record(token).extractedEnc, "the dashboard changes nothing");
    const opened = await call(r.collectToken.GET(req(`/api/collect/${token}`), tokenParams(token)));
    assert.equal(opened.status, 200);
    assert.equal(opened.body.context.status, "pending");
    assert.equal(opened.body.context.extracted, undefined);
    assert.equal(record(token).extractedEnc, undefined);
    assert.equal(record(token).status, "pending");
    assert.ok(store.db.state.auditLog.some((entry) => entry.action === "collect:expired" && entry.subjectId === trip.id));
    // A fresh scan works again.
    assert.equal((await scan(token)).status, 200);
  });

  it("a recent scan is kept; erasure drops an unconfirmed one", async () => {
    const { token, travellerId } = await openLink();
    await scan(token);
    record(token).updatedAt = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString();
    assert.ok((await call(r.collectToken.GET(req(`/api/collect/${token}`), tokenParams(token)))).body.context.extracted.passportNumber);
    const erased = await call(r.erase.DELETE(req("/api/profile/protected", { cookie: await cookieFor(travellerId), method: "DELETE" })));
    assert.equal(erased.status, 200, erased.text);
    assert.equal(record(token).extractedEnc, undefined);
    assert.equal(record(token).status, "pending");
  });

  it("demo sign-in keeps the labelled demonstration fixture as before", async () => {
    process.env.SAFIRI_AUTH_MODE = "demo";
    const { token } = await openLink();
    const scanned = await scan(token);
    assert.match(scanned.body.extracted.passportNumber, /^DEMO-/);
    assert.deepEqual(record(token).extracted, scanned.body.extracted);
    assert.equal(record(token).extractedEnc, undefined);
  });
});

describe("preferences", () => {
  const getPrefs = (cookie: string) => call(r.preferences.GET(req("/api/profile/preferences", { cookie })));
  const putPrefs = (cookie: string, body: unknown) => call(r.preferences.PUT(req("/api/profile/preferences", { cookie, method: "PUT", body })));

  it("keeps the first-run checklist per role, merges per role and follows the person", async () => {
    const cookie = await cookieFor("USR-sipho");
    const empty = await getPrefs(cookie);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.preferences, { role: userOf("USR-sipho").role, firstRun: {} });

    const first = await putPrefs(cookie, { firstRun: { employee: { opened: ["plan", "follow"] } } });
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.body.preferences.firstRun.employee.opened, ["plan", "follow"]);
    assert.equal(first.body.preferences.firstRun.employee.dismissed, false);
    const second = await putPrefs(cookie, { firstRun: { employee: { dismissed: true }, manager: { opened: ["queue"] } } });
    assert.deepEqual(second.body.preferences.firstRun.employee.opened, ["plan", "follow"], "a role's fields not given are kept");
    assert.equal(second.body.preferences.firstRun.employee.dismissed, true);
    assert.deepEqual(second.body.preferences.firstRun.manager.opened, ["queue"]);
    // Another session (another browser) of the same person reads the same.
    const elsewhere = await getPrefs(await cookieFor("USR-sipho"));
    assert.deepEqual(elsewhere.body.preferences, second.body.preferences);
    const cleared = await putPrefs(cookie, { firstRun: { manager: null } });
    assert.deepEqual(Object.keys(cleared.body.preferences.firstRun), ["employee"]);
    // Someone else's are their own.
    assert.deepEqual((await getPrefs(await cookieFor("USR-mandla"))).body.preferences.firstRun, {});
    assert.equal(store.db.state.auditLog.some((entry) => /preferences/.test(entry.action)), false, "interface state is not audited");
  });

  it("refuses unknown keys, roles, bad step ids, too many steps, repeats, oversize bodies and actorId of someone else", async () => {
    const cookie = await cookieFor("USR-sipho");
    for (const [body, field] of [
      [{ theme: "dark" }, "theme"],
      [{ firstRun: [] }, "firstRun"],
      [{ firstRun: { pilot: { dismissed: true } } }, "firstRun.pilot"],
      [{ firstRun: { employee: { dismissed: "yes" } } }, "firstRun.employee.dismissed"],
      [{ firstRun: { employee: { done: [] } } }, "firstRun.employee.done"],
      [{ firstRun: { employee: {} } }, "firstRun.employee"],
      [{ firstRun: { employee: { opened: ["Plan"] } } }, "firstRun.employee.opened"],
      [{ firstRun: { employee: { opened: ["a".repeat(33)] } } }, "firstRun.employee.opened"],
      [{ firstRun: { employee: { opened: ["plan", "plan"] } } }, "firstRun.employee.opened"],
      [{ firstRun: { employee: { opened: Array.from({ length: 21 }, (_, i) => `s${i}`) } } }, "firstRun.employee.opened"],
      [{ firstRun: { employee: { opened: [1] } } }, "firstRun.employee.opened"],
    ] as Array<[unknown, string]>) {
      const refused = await putPrefs(cookie, body);
      assert.equal(refused.status, 400, `${JSON.stringify(body)}: ${refused.text}`);
      assert.equal(refused.body.code, "invalid_preferences");
      assert.equal(refused.body.field, field);
    }
    assert.equal((await putPrefs(cookie, {})).status, 400, "nothing to change");
    assert.equal((await putPrefs(cookie, { firstRun: { employee: { opened: ["x".repeat(4100)] } } })).status, 413);
    assert.equal(userOf("USR-sipho").preferences, undefined, "nothing stored by a refused request");
    const sneaky = await putPrefs(cookie, { actorId: "USR-mandla", firstRun: { employee: { dismissed: true } } });
    assert.equal(sneaky.status, 200);
    assert.equal(userOf("USR-mandla").preferences, undefined, "actorId is ignored with real sign-in");
    assert.equal(userOf("USR-sipho").preferences!.firstRun!.employee!.dismissed, true);
    assert.equal((await call(r.preferences.GET(req("/api/profile/preferences")))).status, 401);
  });
});

describe("/api/auth/me", () => {
  it("lists whom the person may act for and which Hub scenarios the server would start for them", async () => {
    const naledi = await call(r.me.GET(req("/api/auth/me", { cookie: await cookieFor("USR-naledi") })));
    assert.deepEqual(naledi.body.actsFor.map((entry: { userId: string }) => entry.userId), ["USR-mandla"]);
    assert.ok(naledi.body.actsFor[0].validUntil);
    const allowed = (body: Record<string, any>) => Object.fromEntries(body.scenarios.map((s: { id: string; allowed: boolean }) => [s.id, s.allowed]));
    assert.deepEqual(allowed(naledi.body), { "01": true, "02": true, "03": true, "04": true, "05": true, "06": false });

    const sipho = await call(r.me.GET(req("/api/auth/me", { cookie: await cookieFor("USR-sipho") })));
    assert.deepEqual(sipho.body.actsFor, []);
    assert.deepEqual(allowed(sipho.body), { "01": true, "02": true, "03": true, "04": false, "05": true, "06": false });
    const refusal = sipho.body.scenarios.find((s: { id: string }) => s.id === "04");
    assert.equal(refusal.status, 403);
    assert.match(refusal.reason, /no valid on-behalf grant/);
    assert.deepEqual(sipho.body.profile, { complete: false, missing: ["legal-name", "travel-document", "date-of-birth", "nationality"], consentCurrent: false });

    // The prediction matches what the start route actually answers.
    for (const scenario of SCENARIOS) {
      const started = await call(r.start.POST(req("/api/trips/start", { cookie: await cookieFor("USR-sipho"), body: { prompt: scenario.seedPrompt, pipeline: scenario.pipeline, tripSeed: structuredClone(scenario.seedTrip) } })));
      assert.equal(started.status === 200, allowed(sipho.body)[scenario.id], `scenario ${scenario.id}: ${started.status} ${started.text.slice(0, 120)}`);
    }

    process.env.SAFIRI_AUTH_MODE = "demo";
    const demo = await call(r.me.GET(req("/api/auth/me", { cookie: await cookieFor("USR-sipho") })));
    assert.ok(demo.body.scenarios.every((s: { allowed: boolean }) => s.allowed), "demo sign-in mode refuses none");
    process.env.SAFIRI_AUTH_MODE = "required";
    const signedOut = await call(r.me.GET(req("/api/auth/me")));
    assert.deepEqual(signedOut.body, { authMode: "required", user: null });
  });
});
