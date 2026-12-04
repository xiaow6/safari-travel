/**
 * E-mail notifications: audit → outbox mapping, de-duplication, atomicity
 * with the business transaction, delivery with retries, restart recovery,
 * the allow-list, the log-only default (no network) and the SMTP adapter
 * against an in-process SMTP server. No external service is contacted.
 */

process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";

import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { createServer, Socket, type Server } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AuditLogEntry, OutboxNotification, Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let rules: typeof import("../lib/notify/rules");
let enqueue: typeof import("../lib/notify/enqueue");
let worker: typeof import("../lib/notify/worker");
let transport: typeof import("../lib/notify/transport");
let config: typeof import("../lib/server/config");
let startRoute: typeof import("../app/api/trips/start/route");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");

const temporaryRoot = mkdtempSync(join(tmpdir(), "safiri-notify-test-"));
const originalFetch = globalThis.fetch;
const originalConnect = Socket.prototype.connect;
let networkCalls = 0;

before(async () => {
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("notification tests must not use fetch");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  rules = await import("../lib/notify/rules");
  enqueue = await import("../lib/notify/enqueue");
  worker = await import("../lib/notify/worker");
  transport = await import("../lib/notify/transport");
  config = await import("../lib/server/config");
  startRoute = await import("../app/api/trips/start/route");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
});

after(() => {
  globalThis.fetch = originalFetch;
  Socket.prototype.connect = originalConnect;
  rmSync(temporaryRoot, { recursive: true, force: true });
  assert.equal(networkCalls, 0);
});

beforeEach(() => {
  delete process.env.SAFIRI_PUBLIC_URL;
  seed(42);
  store.db.bootstrapped = true;
});

const post = (body: unknown) => new Request("http://safiri.test/api", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function start(id: string): Promise<Trip> {
  const fixture = scenarios.find((scenario) => scenario.id === id)!;
  const response = await startRoute.POST(post({
    prompt: fixture.seedPrompt, actorId: fixture.seedActorId, pipeline: fixture.pipeline, tripSeed: structuredClone(fixture.seedTrip),
  }));
  const body = await response.json() as { trip: Trip; error?: string };
  assert.equal(response.status, 200, body.error);
  return body.trip;
}

async function advance(trip: Trip, opKey: string, actorId: string): Promise<Trip> {
  const response = await advanceRoute.POST(post({ opKey, actorId, expectedStage: trip.stage }), params(trip.id));
  const body = await response.json() as { trip: Trip; error?: string };
  assert.equal(response.status, 200, body.error);
  return body.trip;
}

const outbox = () => store.db.state.notificationOutbox;
const summary = (rows = outbox()) => rows.map((row) => `${row.kind}→${row.recipientId}`).sort();
const user = (id: string) => store.db.state.users.find((candidate) => candidate.id === id)!;

describe("audit → notification rules", () => {
  it("single approval: approver asked, owner told, owner and travellers get the simulated confirmation", async () => {
    let trip = await start("03");
    assert.deepEqual(summary(), ["approval-request→USR-tshabalala"]);
    const request = outbox()[0];
    assert.match(request.subject, /^Approval needed: Johannesburg → Cape Town|^Approval needed: .*Cape Town/);
    assert.match(request.text, /ZAR 29 860/, "the approver sees the amount");
    assert.match(request.text, /no approve button/);
    assert.doesNotMatch(request.text + request.html, /https?:\/\//, "no link without SAFIRI_PUBLIC_URL");

    trip = await advance(trip, "approve", "USR-tshabalala");
    const after = outbox().slice(1);
    const travellers = trip.travellerIds.filter((id) => id !== trip.ownerId);
    assert.deepEqual(summary(after), [
      "approval-result→USR-sipho",
      "booking-confirmed→USR-sipho",
      ...travellers.map((id) => `booking-confirmed→${id}`),
    ].sort());
    const ownerConfirm = after.find((row) => row.kind === "booking-confirmed" && row.recipientId === "USR-sipho")!;
    assert.match(ownerConfirm.subject, /^\[Simulated\] Booking confirmed/);
    assert.match(ownerConfirm.text, /SIMULATED booking/);
    assert.match(ownerConfirm.html, /Simulated booking\./);
    assert.match(ownerConfirm.text, /Charged \(simulated\): ZAR 29 860/);
    assert.match(ownerConfirm.text, /PNR-/);
    for (const row of after.filter((candidate) => candidate.kind === "booking-confirmed" && candidate.recipientId !== "USR-sipho")) {
      assert.doesNotMatch(row.text + row.html + row.subject, /ZAR|R\s?\d/, `traveller ${row.recipientId} sees no amount`);
      assert.match(row.subject, /^\[Simulated\]/);
    }
    for (const row of outbox()) {
      assert.doesNotMatch(row.text + row.html, /passport|scrypt|tokenHash/i, "no identity documents or secrets");
      assert.equal(row.to, user(row.recipientId).email);
      assert.equal(row.status, "pending");
    }
  });

  it("dual approval: department head, then CFO; the owner hears only the final result", async () => {
    let trip = await start("02");
    assert.deepEqual(summary(), ["approval-request→USR-tshabalala"]);
    trip = await advance(trip, "approve", "USR-tshabalala");
    assert.deepEqual(summary(outbox().slice(1)), ["approval-request→USR-mandla"], "the CFO's turn, no result yet");
    assert.match(outbox()[1].text, /as CFO/);
    trip = await advance(trip, "finance-approve", "USR-mandla");
    assert.deepEqual(summary(outbox().slice(2)), ["approval-result→USR-sipho", "booking-confirmed→USR-sipho"]);
    assert.match(outbox().find((row) => row.kind === "approval-result")!.text, /Mandla Pieterse approved your trip/);
  });

  it("a decline reaches the owner; self-service sends only the confirmation", async () => {
    const declined = await start("03");
    await advance(declined, "decline", "USR-tshabalala");
    const result = outbox().find((row) => row.kind === "approval-result")!;
    assert.match(result.subject, /^Declined:/);
    assert.match(result.text, /Nothing was booked or charged/);
    assert.equal(outbox().some((row) => row.kind === "booking-confirmed"), false);

    seed(42);
    const self = await start("01");
    assert.deepEqual(summary(), [], "nobody else must approve a self-service trip");
    await advance(self, "confirm-booking", "USR-sipho");
    assert.deepEqual(summary(), ["booking-confirmed→USR-sipho"]);
  });

  it("maps failures, price changes and reassignment; skips deactivated and other-tenant recipients", () => {
    const trip = structuredClone(store.db.state.trips[0] ?? null) as Trip | null;
    assert.equal(trip, null, "seed has no trips; this test builds its own");
    const users = store.db.state.users;
    const base: Trip = {
      id: "TRIP-x", orgId: "ORG-stdbank", pattern: "03", pipeline: "booking", ownerId: "USR-sipho", travellerIds: ["USR-sipho", "USR-naledi"],
      origin: "Johannesburg", destination: "Cape Town", startDate: "2026-09-22", endDate: "2026-09-24", costCentreId: "CC", status: "awaiting-approval",
      stage: "approve", totalZar: 1000, bookings: [], approvals: [],
      approvalWorkflow: { kind: "single", round: 2, steps: [{ key: "approve", actorId: "USR-mandla", actorName: "M", roleLabel: "Manager" }] },
    } as unknown as Trip;
    let n = 0;
    const entry = (action: string, payload: Record<string, unknown> = {}, actorId = "SYSTEM"): AuditLogEntry => ({
      id: `AUDIT-${++n}`, orgId: "ORG-stdbank", actorId, actorKind: "system", action, subjectKind: "trip", subjectId: "TRIP-x", payload, at: "", hash: "", hashPrev: null,
    } as AuditLogEntry);

    const reroute = rules.planNotifications([entry("pipeline:reroute:reapproval", { deltaZar: 400, cartTotalZar: 1400, approvedCapZar: 1000 })], { trips: [base], users });
    assert.deepEqual(reroute.map((item) => `${item.kind}→${item.recipientId}`).sort(), ["action-needed→USR-sipho", "approval-request→USR-mandla"]);
    assert.equal((reroute.find((item) => item.kind === "approval-request")!.detail as { reapproval: boolean }).reapproval, true);

    const failed = rules.planNotifications([entry("ai:stage:soft-fail:search", { error: "x" }), entry("payment:failed")], { trips: [{ ...base, stage: "pay" }], users });
    assert.deepEqual(failed.map((item) => `${item.kind}:${(item.detail as { reason: string }).reason}`), ["action-needed:payment-failed"], "one per kind per transaction, the latest cause");

    const reassigned = rules.planNotifications([entry("admin:approval:reassign", { toApproverId: "USR-mandla" }, "USR-admin")], { trips: [base], users });
    assert.equal((reassigned[0].detail as { reassigned: boolean }).reassigned, true);

    const gone = users.map((candidate) => candidate.id === "USR-mandla" ? { ...candidate, deactivatedAt: "2026-09-01" } : candidate);
    assert.deepEqual(rules.planNotifications([entry("stage:plan:confirm")], { trips: [base], users: gone }), [], "deactivated approver gets nothing");
    const foreign = users.map((candidate) => candidate.id === "USR-mandla" ? { ...candidate, orgId: "ORG-other" } : candidate);
    assert.deepEqual(rules.planNotifications([entry("stage:plan:confirm")], { trips: [base], users: foreign }), [], "never across tenants");
    assert.deepEqual(rules.planNotifications([entry("ai:stage:done:plan"), entry("tool:search_flights")], { trips: [base], users }), [], "routine entries map to nothing");
  });

  it("renders a direct link only from SAFIRI_PUBLIC_URL and never an approval link", async () => {
    process.env.SAFIRI_PUBLIC_URL = "https://safiri.example.com/";
    const trip = await start("03");
    const row = outbox()[0];
    assert.match(row.text, new RegExp(`Open the trip: https://safiri\\.example\\.com/#trip/${trip.id}`));
    assert.match(row.html, new RegExp(`href="https://safiri\\.example\\.com/#trip/${trip.id}"`));
    assert.doesNotMatch(row.text + row.html, /approve\?|\/advance|opKey|token=/i);
  });
});

describe("outbox in the business transaction", () => {
  it("de-duplicates by audit entry and recipient", async () => {
    await start("03");
    const entries = store.db.state.auditLog;
    const again = enqueue.buildOutboxRows(store.db.state, entries, { now: new Date(), publicUrl: null });
    assert.deepEqual(again, [], "re-processing the same audit entries adds nothing");
    assert.equal(new Set(outbox().map((row) => row.id)).size, outbox().length);
    assert.match(outbox()[0].id, /^AUDIT-\d+:USR-tshabalala$/);
  });

  it("a rolled-back transaction leaves no notification", async () => {
    const trip = await start("03");
    const before = outbox().length;
    await assert.rejects(store.db.tx(() => {
      const row = store.db.state.trips.find((candidate) => candidate.id === trip.id)!;
      row.stage = "distribute";
      row.status = "booked";
      store.appendAudit({ orgId: row.orgId, actorId: "SYSTEM", actorKind: "system", action: "stage:pay:settled", subjectKind: "trip", subjectId: row.id, payload: {} });
      throw new Error("payment provider timed out");
    }), /timed out/);
    assert.equal(outbox().length, before);
  });
});

/** A transport that fails a chosen number of times, then succeeds. */
function flaky(failures: number, message = "421 try later") {
  const sent: string[] = [];
  let left = failures;
  return {
    sent,
    transport: {
      kind: "smtp" as const,
      async send(mail: { id: string }) {
        if (left-- > 0) throw new Error(message);
        sent.push(mail.id);
      },
      close() {},
    },
  };
}

describe("delivery", () => {
  it("retries with backoff, records attempts and the last error, then marks failed at the limit", async () => {
    await start("03");
    const id = outbox()[0].id;
    const t0 = Date.parse(outbox()[0].nextAttemptAt) + 1_000;
    const at = (seconds: number) => new Date(t0 + seconds * 1000);
    let clock = at(0);
    const now = () => clock;
    const { transport: t, sent } = flaky(10);
    const options = { transport: t, config: { allowlist: null, maxAttempts: 3 }, now };
    const row = () => outbox().find((candidate) => candidate.id === id)!;
    // Ignore the other rows: only this one is due.
    for (const other of outbox()) if (other.id !== id) other.status = "sent";

    assert.deepEqual(await worker.deliverDue(options), { sent: 0, retrying: 1, failed: 0, suppressed: 0 });
    assert.equal(row().attempts, 1);
    assert.equal(row().lastError, "421 try later");
    assert.equal(row().nextAttemptAt, at(30).toISOString(), "first retry after 30 s");
    assert.deepEqual(await worker.deliverDue(options), { sent: 0, retrying: 0, failed: 0, suppressed: 0 }, "not due yet");
    clock = at(30);
    await worker.deliverDue(options);
    assert.equal(row().nextAttemptAt, at(90).toISOString(), "then 60 s");
    clock = at(90);
    assert.deepEqual(await worker.deliverDue(options), { sent: 0, retrying: 0, failed: 1, suppressed: 0 });
    assert.equal(row().status, "failed");
    assert.equal(row().attempts, 3);
    assert.equal(sent.length, 0);

    worker.requeue(row(), clock);
    const ok = flaky(0);
    await worker.deliverDue({ ...options, transport: ok.transport });
    assert.equal(row().status, "sent");
    assert.equal(row().manualRetries, 1);
    assert.equal(row().lastError, undefined);
    assert.deepEqual(ok.sent, [id]);
  });

  it("suppresses recipients outside the allow-list", async () => {
    let trip = await start("03");
    trip = await advance(trip, "approve", "USR-tshabalala");
    const allowed = user("USR-sipho").email;
    const { transport: t, sent } = flaky(0);
    const report = await worker.deliverDue({ transport: t, config: { allowlist: [allowed.toLowerCase()], maxAttempts: 3 } });
    assert.equal(report.sent, sent.length);
    assert.ok(sent.every((id) => id.endsWith(":USR-sipho")));
    assert.ok(report.suppressed >= 4);
    for (const row of outbox()) {
      assert.equal(row.status, row.recipientId === "USR-sipho" ? "sent" : "suppressed");
    }
    const domain = worker.isAllowed("someone@Example.com", ["@example.com"]);
    assert.equal(domain, true);
    assert.equal(worker.isAllowed("someone@evil-example.com", ["@example.com"]), false);
  });

  it("continues after a restart, including a send that was interrupted", async () => {
    const file = join(temporaryRoot, "restart.json");
    store.db.loadSync(file);
    store.db.bootstrapped = true;
    await store.db.flush();
    let trip = await start("03");
    trip = await advance(trip, "approve", "USR-tshabalala");
    const total = outbox().length;
    // Crash in the middle of a round: one row claimed as "sending", none recorded.
    await store.db.tx(() => {
      outbox()[0].status = "sending";
      outbox()[0].attempts = 1;
    });
    await store.db.close();
    store.db.reset();
    store.db.loadSync(file); // the restarted process
    store.db.bootstrapped = true;
    assert.equal(outbox().length, total, "nothing queued was lost");
    assert.equal(await worker.recoverInterrupted(), 1);
    const { transport: t, sent } = flaky(0);
    await worker.deliverDue({ transport: t, config: { allowlist: null, maxAttempts: 3 } });
    assert.equal(sent.length, total);
    assert.ok(outbox().every((row) => row.status === "sent"));
    assert.equal(outbox()[0].attempts, 2, "the interrupted attempt stays counted");
    await store.db.close();
    store.db.loadSync(null);
  });
});

describe("transports and configuration", () => {
  const keys = ["SMTP_URL", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_TLS", "SAFIRI_NOTIFY_ALLOWLIST", "SAFIRI_NOTIFY_MAX_ATTEMPTS", "SAFIRI_PUBLIC_URL"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const reset = () => { for (const key of keys) delete process.env[key]; };
  after(() => { for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });

  it("demo mode without SMTP is log-only and opens no connection", async () => {
    reset();
    assert.equal(process.env.SAFIRI_AI_MODE, "demo");
    const cfg = config.getNotifyConfig();
    assert.deepEqual(cfg.transport, { kind: "log" });
    let sockets = 0;
    Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
      sockets += 1;
      return (originalConnect as (...a: unknown[]) => Socket).apply(this, args);
    } as typeof Socket.prototype.connect;
    try {
      const lines: string[] = [];
      const log = transport.createLogTransport((line) => lines.push(line));
      await start("03");
      await worker.deliverDue({ transport: log, config: cfg });
      assert.equal(outbox()[0].status, "sent");
      assert.equal(outbox()[0].transport, "log");
      assert.equal(lines.length, 1);
      assert.match(lines[0], /not sent \(log-only transport\).*l\*\*\*@/);
      assert.equal(sockets, 0, "no socket was opened");
    } finally {
      Socket.prototype.connect = originalConnect;
    }
  });

  it("validates SMTP and public URL settings strictly without echoing secrets", () => {
    const secret = "Sm7p-s3cret!";
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ SMTP_URL: `smtp://app:${secret}@mail.example.com:587` }, /SMTP_FROM is required/],
      [{ SMTP_URL: `http://app:${secret}@mail.example.com`, SMTP_FROM: "a@b.co" }, /must look like smtp/],
      [{ SMTP_URL: "smtp://mail.example.com", SMTP_PASSWORD: secret, SMTP_FROM: "a@b.co" }, /needs a user name/],
      [{ SMTP_URL: `smtp://app:${secret}@mail.example.com`, SMTP_PASSWORD: secret, SMTP_FROM: "a@b.co" }, /either in SMTP_URL or in SMTP_PASSWORD/],
      [{ SMTP_PASSWORD: secret }, /SMTP_URL is not/],
      [{ SMTP_URL: "smtps://u@mail.example.com", SMTP_TLS: "none", SMTP_FROM: "a@b.co" }, /contradicts/],
      [{ SAFIRI_NOTIFY_ALLOWLIST: "ops@example.com, not-an-address" }, /ALLOWLIST/],
      [{ SAFIRI_NOTIFY_MAX_ATTEMPTS: "0" }, /1 to 20/],
    ];
    for (const [env, pattern] of cases) {
      reset();
      Object.assign(process.env, env);
      assert.throws(() => config.getNotifyConfig(), (error: Error) => pattern.test(error.message) && !error.message.includes(secret), JSON.stringify(Object.keys(env)));
    }
    reset();
    Object.assign(process.env, { SMTP_URL: "smtp://app@mail.example.com", SMTP_PASSWORD: secret, SMTP_FROM: "Safiri <noreply@example.com>", SAFIRI_NOTIFY_ALLOWLIST: "QA@Example.com,@example.org" });
    const cfg = config.getNotifyConfig();
    assert.deepEqual(cfg.transport, { kind: "smtp", host: "mail.example.com", port: 587, secure: false, requireTls: true, user: "app", password: secret, from: "Safiri <noreply@example.com>" });
    assert.deepEqual(cfg.allowlist, ["qa@example.com", "@example.org"]);
    reset();
    for (const bad of ["ftp://x.example", "https://x.example/?a=1", "https://u:p@x.example", "safiri.example.com"]) {
      process.env.SAFIRI_PUBLIC_URL = bad;
      assert.throws(() => config.getPublicUrl(), /SAFIRI_PUBLIC_URL/);
    }
    process.env.SAFIRI_PUBLIC_URL = "https://safiri.example.com/app/";
    assert.equal(config.getPublicUrl(), "https://safiri.example.com/app");
    reset();
  });

  it("delivers through SMTP and keeps the password out of errors", async () => {
    const smtp = await fakeSmtp();
    try {
      const password = `pw-${randomBytes(6).toString("hex")}`;
      const base = { kind: "smtp" as const, host: "127.0.0.1", port: smtp.port, secure: false, requireTls: false, user: "safiri", from: "Safiri <noreply@example.com>" };
      const good = await transport.createSmtpTransport({ ...base, password: smtp.password });
      await start("03");
      await worker.deliverDue({ transport: good, config: { allowlist: null, maxAttempts: 3 } });
      good.close();
      assert.equal(outbox()[0].status, "sent");
      assert.equal(smtp.messages.length, 1);
      const raw = smtp.messages[0];
      assert.match(raw, /^Subject: =\?UTF-8\?Q\?Approval_needed=3A_Johannesburg/m);
      assert.match(raw, /^Message-ID: <AUDIT-\d+\.USR-tshabalala@notify\.safiri>/m);
      assert.match(raw, /^X-Safiri-Notification-ID: AUDIT-\d+:USR-tshabalala/m);
      assert.match(raw, /multipart\/alternative/);

      // Wrong password, then a server that refuses the message.
      const bad = await transport.createSmtpTransport({ ...base, password });
      await assert.rejects(bad.send({ id: "x", to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>" }), (error: Error) =>
        /535|auth/i.test(error.message) && !error.message.includes(password));
      bad.close();
      smtp.rejectData = true;
      const refused = await transport.createSmtpTransport({ ...base, password: smtp.password });
      await assert.rejects(refused.send({ id: "y", to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>" }), /451/);
      refused.close();
    } finally {
      await smtp.close();
    }
  });
});

describe("admin API and health", () => {
  const ADMIN = "USR-notify-admin";
  const OTHER_ADMIN = "USR-other-admin";
  after(() => { delete process.env.SAFIRI_AUTH_MODE; });

  async function signedIn(userId: string) {
    const password = await import("../lib/auth/password");
    const loginRoute = await import("../app/api/auth/login/route");
    const secret = randomBytes(18).toString("base64url");
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
    const response = await loginRoute.POST(post({ email: user(userId).email, password: secret }));
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get("set-cookie")!.split(";")[0];
  }
  const get = (url: string, cookie?: string) => new Request(url, { headers: cookie ? { cookie } : {} });
  const person = (id: string, orgId: string): User => ({
    id, orgId, role: "admin", tier: 3, email: `${id.toLowerCase()}@example.test`, firstName: "Admin", lastName: id, department: "IT", costCentreId: "CC-OPS-HR-2026",
  } as User);

  it("lists only the own organisation, retries failed items and reports outbox health", async () => {
    // Build the outbox in demo mode, then switch to real sign-in.
    let trip = await start("03");
    trip = await advance(trip, "approve", "USR-tshabalala");
    process.env.SAFIRI_AUTH_MODE = "required";
    store.db.state.users.push(person(ADMIN, "ORG-stdbank"), person(OTHER_ADMIN, "ORG-other"));
    store.db.state.organizations.push({ id: "ORG-other", name: "Other", country: "KE" } as never);
    const failedRow = outbox()[0];
    failedRow.status = "failed";
    failedRow.attempts = 8;
    failedRow.lastError = "550 mailbox unavailable";

    const list = await import("../app/api/admin/notifications/route");
    const retry = await import("../app/api/admin/notifications/[id]/retry/route");
    const health = await import("../app/api/health/route");

    assert.equal((await list.GET(get("http://safiri.test/api/admin/notifications"))).status, 401);
    const cookie = await signedIn(ADMIN);
    const response = await list.GET(get("http://safiri.test/api/admin/notifications?status=failed", cookie));
    const body = await response.json() as { counts: Record<string, number>; notifications: Array<Record<string, unknown>> };
    assert.equal(response.status, 200);
    assert.equal(body.counts.failed, 1);
    assert.equal(body.notifications.length, 1);
    assert.equal(body.notifications[0].lastError, "550 mailbox unavailable");
    assert.equal("text" in body.notifications[0] || "html" in body.notifications[0], false, "bodies are not listed");

    const otherCookie = await signedIn(OTHER_ADMIN);
    const foreign = await (await list.GET(get("http://safiri.test/api/admin/notifications", otherCookie))).json() as { notifications: unknown[] };
    assert.equal(foreign.notifications.length, 0, "another tenant sees nothing");
    const foreignRetry = await retry.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie: otherCookie }, body: "{}" }), params(failedRow.id));
    assert.equal(foreignRetry.status, 404);

    const sentRow = outbox()[1];
    sentRow.status = "sent";
    const notRetryable = await retry.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie }, body: "{}" }), params(sentRow.id));
    assert.equal(notRetryable.status, 409);

    const ok = await retry.POST(new Request("http://safiri.test/api", { method: "POST", headers: { cookie }, body: "{}" }), params(failedRow.id));
    assert.equal(ok.status, 200);
    assert.equal(failedRow.status, "pending");
    assert.equal(failedRow.attempts, 0);
    assert.equal(store.db.state.auditLog.at(-1)!.action, "admin:notification:retry");
    assert.equal(outbox().filter((row) => row.auditId === store.db.state.auditLog.at(-1)!.id).length, 0, "an admin retry is not itself mailed");

    const anonymous = await (await health.GET(get("http://safiri.test/api/health"))).json() as Record<string, unknown>;
    assert.equal("notifications" in anonymous, false, "not exposed without a session");
    const signed = await (await health.GET(get("http://safiri.test/api/health", cookie))).json() as Record<string, unknown>;
    assert.equal("notifications" in signed || "counts" in signed, false, "store-wide volumes are not shown when the store holds several organisations");
    assert.equal(signed.auditChainOk, true);
    const after = await (await list.GET(get("http://safiri.test/api/admin/notifications", cookie))).json() as { counts: Record<string, number> };
    assert.equal(after.counts.failed, 0, "the administrator reads their own organisation's outbox instead");
    assert.equal(after.counts.sent, 1);
  });
});

/** Just enough SMTP (EHLO, AUTH PLAIN, MAIL, RCPT, DATA) to receive messages. */
async function fakeSmtp() {
  const state = { messages: [] as string[], rejectData: false, password: `ok-${randomBytes(6).toString("hex")}` };
  const server: Server = createServer((socket) => {
    let buffer = "";
    let inData = false;
    let data: string[] = [];
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            if (state.rejectData) socket.write("451 4.3.0 try again later\r\n");
            else { state.messages.push(data.join("\r\n")); socket.write("250 2.0.0 queued\r\n"); }
            data = [];
          } else data.push(line.startsWith("..") ? line.slice(1) : line);
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO" || verb === "HELO") socket.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (verb === "AUTH") {
          const decoded = Buffer.from(line.split(" ")[2] ?? "", "base64").toString("utf8").split("\0");
          socket.write(decoded[2] === state.password ? "235 2.7.0 ok\r\n" : "535 5.7.8 authentication failed\r\n");
        } else if (verb === "MAIL" || verb === "RCPT" || verb === "RSET" || verb === "NOOP") socket.write("250 ok\r\n");
        else if (verb === "DATA") { inData = true; socket.write("354 go\r\n"); }
        else if (verb === "QUIT") { socket.write("221 bye\r\n"); socket.end(); }
        else socket.write("502 not implemented\r\n");
      }
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return Object.assign(state, {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}

export type { OutboxNotification, User };
