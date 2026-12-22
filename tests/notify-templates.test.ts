/**
 * Round 6 notifications: overdue-approval reminders sent by the delivery
 * loop's timer with their own template, change and cancellation requests
 * and their outcomes, the profile-incomplete notice and stand-in delegation
 * notices. Memory store, demo mode, no network; the loop runs only where a
 * test starts it, against a recording transport.
 */
process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";

import { strict as assert } from "node:assert";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import type { AuditLogEntry, OutboxNotification, Trip } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let scenarios: typeof import("../lib/pipeline/scenarios").SCENARIOS;
let runner: typeof import("../lib/pipeline/runner");
let rules: typeof import("../lib/notify/rules");
let enqueue: typeof import("../lib/notify/enqueue");
let worker: typeof import("../lib/notify/worker");
let advanceRoute: typeof import("../app/api/trips/[id]/advance/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const ORG = "ORG-stdbank";
const OWNER = "USR-sipho";
const MANAGER = "USR-tshabalala";
const CFO = "USR-mandla";

before(async () => {
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("notification template tests must not use the network");
  };
  store = await import("../lib/db/store");
  // Waiting times are measured on the business clock; these tests move the
  // (mocked) real clock, so make the two the same.
  (await import("../lib/pipeline/clock")).setBusinessClock(() => Date.now());
  ({ seed } = await import("../lib/seed/seed"));
  ({ SCENARIOS: scenarios } = await import("../lib/pipeline/scenarios"));
  runner = await import("../lib/pipeline/runner");
  rules = await import("../lib/notify/rules");
  enqueue = await import("../lib/notify/enqueue");
  worker = await import("../lib/notify/worker");
  advanceRoute = await import("../app/api/trips/[id]/advance/route");
});

beforeEach(() => {
  delete process.env.SAFIRI_AUTH_MODE;
  process.env.SAFIRI_PUBLIC_URL = "https://safiri.example.test";
  seed(42);
  store.db.bootstrapped = true;
});

afterEach(() => {
  worker.stopDeliveryLoop();
  mock.timers.reset();
  delete process.env.SAFIRI_PUBLIC_URL;
});

after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(networkCalls, 0);
});

const outbox = () => store.db.state.notificationOutbox ?? [];
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const kinds = (rows: OutboxNotification[]) => rows.map((row) => `${row.kind}→${row.recipientId}`).sort();

async function start(id: string): Promise<Trip> {
  const f = scenarios.find((s) => s.id === id)!;
  return store.db.tx(() => runner.startTrip(f.seedPrompt, { initiatorId: f.seedActorId, pipeline: f.pipeline, tripSeed: structuredClone(f.seedTrip) as Partial<Trip> }));
}

async function advance(tripId: string, body: Record<string, unknown>) {
  const response = await advanceRoute.POST(new Request(`http://safiri.test/api/trips/${tripId}/advance`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: tripId }) });
  const json = await response.json() as Record<string, any>;
  assert.equal(response.status, 200, JSON.stringify(json));
  return json.trip as Trip;
}

async function booked(): Promise<Trip> {
  const trip = await start("03");
  await advance(trip.id, { opKey: "approve", expectedStage: "approve" });
  assert.equal(tripOf(trip.id).stage, "done");
  return tripOf(trip.id);
}

const org = () => store.db.state.organizations.find((o) => o.id === ORG)!;

describe("overdue reminders on the delivery loop", () => {
  it("sendDueReminders queues one approval-overdue e-mail per gate without anyone opening the inbox", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-04T13:00:00Z") }); // Friday 15:00 SAST
    org().approvalSla = { workingHours: 4, dayStartHour: 8, dayEndHour: 17, remind: true };
    const trip = await start("03");
    const before = outbox().length;
    assert.deepEqual(await worker.sendDueReminders(new Date()), [], "not overdue yet");

    const late = new Date("2026-12-07T09:00:00Z"); // Monday 11:00 SAST, due 10:00
    assert.deepEqual(await worker.sendDueReminders(late), [trip.id]);
    const rows = outbox().slice(before);
    assert.deepEqual(kinds(rows), [`approval-overdue→${MANAGER}`]);
    const [row] = rows;
    assert.match(row.subject, /^Overdue approval: .*\(TRP|^Overdue approval: /);
    assert.match(row.text, /was due by 7 Dec 2026 10:00 SAST/);
    assert.match(row.text, /nothing happens automatically/);
    assert.match(row.text, /Waiting: 5 working hours/);
    assert.doesNotMatch(row.text, /approve\?|one-click|token=/i);
    assert.match(row.html, /was due by 7 Dec 2026 10:00 SAST/);
    assert.equal(row.status, "pending");
    assert.equal(row.id, `${store.db.state.auditLog.find((e) => e.action === "approval:sla:overdue")!.id}:${MANAGER}`);

    assert.deepEqual(await worker.sendDueReminders(new Date("2026-12-08T09:00:00Z")), [], "once per gate, round and approver");
    assert.equal(outbox().length, before + 1);
    assert.equal(tripOf(trip.id).stage, "approve", "nothing decided automatically");
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("the loop sends them on its timer, only once started, and delivers them in the same round", async () => {
    org().approvalSla = { workingHours: 1, dayStartHour: 8, dayEndHour: 17, remind: true };
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-07T07:00:00Z") }); // Monday 09:00 SAST
    const trip = await start("03");
    const sent: string[] = [];
    const late = new Date("2026-12-07T12:00:00Z");
    assert.equal(worker.REMINDER_INTERVAL_MS, 60_000);
    worker.startDeliveryLoop({
      transport: { kind: "log", send: async (mail: { subject: string }) => { sent.push(mail.subject); }, close() {} } as never,
      config: { allowlist: null, maxAttempts: 3 },
      now: () => late,
      intervalMs: 60_000,
      boot: async () => {},
    });
    for (let i = 0; i < 50 && !sent.length; i += 1) await new Promise((resolve) => setImmediate(resolve));
    worker.stopDeliveryLoop();
    assert.deepEqual(sent.filter((subject) => subject.startsWith("Overdue approval")).length, 1, sent.join(" | "));
    const row = outbox().find((candidate) => (candidate.kind as string) === "approval-overdue")!;
    assert.equal(row.tripId, trip.id);
    assert.equal(row.status, "sent");
  });

  it("switching reminders off on the loop sends none", async () => {
    org().approvalSla = { workingHours: 1, dayStartHour: 8, dayEndHour: 17, remind: true };
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-07T07:00:00Z") });
    await start("03");
    worker.startDeliveryLoop({
      transport: { kind: "log", send: async () => {}, close() {} } as never,
      config: { allowlist: null, maxAttempts: 3 },
      now: () => new Date("2026-12-07T12:00:00Z"),
      boot: async () => {},
      reminderIntervalMs: 0,
    });
    for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
    worker.stopDeliveryLoop();
    assert.equal(store.db.state.auditLog.filter((e) => e.action === "approval:sla:overdue").length, 0);
  });
});

describe("withdrawn requests", () => {
  it("the approver it waited on hears it was withdrawn, with the reason; the owner gets nothing", async () => {
    const trip = await start("03");
    assert.equal(trip.stage, "approve");
    const before = outbox().length;
    await advance(trip.id, { opKey: "withdraw", actorId: OWNER, expectedStage: "approve", note: "The review moved online." });
    const rows = outbox().slice(before);
    assert.deepEqual(kinds(rows), [`request-withdrawn→${MANAGER}`]);
    assert.match(rows[0].subject, /^Request withdrawn: /);
    assert.match(rows[0].text, /withdrew this trip request, which was waiting for your approval as Manager\. There is nothing for you to decide\./);
    assert.match(rows[0].text, /Reason: The review moved online\./);
    assert.match(rows[0].text, /Nothing was booked or charged\./);
  });
});

describe("change and cancellation requests", () => {
  it("the approver gets a change-request e-mail and the owner the simulated outcome, not the generic templates", async () => {
    const trip = await booked();
    const before = outbox().length;
    await advance(trip.id, { opKey: "request-change", expectedStage: "done", args: { reason: "The workshop moved by a day.", startDate: "2026-09-23", endDate: "2026-09-26" } });
    let rows = outbox().slice(before);
    assert.deepEqual(kinds(rows), [`change-request→${MANAGER}`]);
    assert.match(rows[0].subject, /^Change to approve: /);
    assert.match(rows[0].text, /Reason: The workshop moved by a day\./);
    assert.match(rows[0].text, /New dates: 23 Sep 2026 – 26 Sep 2026/);
    const request = tripOf(trip.id).changeRequests!.at(-1)!;
    if (request.deltaZar > 0) assert.match(rows[0].text, /Additional charge \(simulated\): ZAR/);

    const mid = outbox().length;
    await advance(trip.id, { opKey: "approve", expectedStage: "approve" });
    rows = outbox().slice(mid);
    assert.ok(!rows.some((row) => row.kind === "approval-result"), "no generic approval result for a change");
    const result = rows.find((row) => (row.kind as string) === "change-result")!;
    assert.equal(result.recipientId, OWNER);
    assert.match(result.subject, /^\[Simulated\] Trip changed: /);
    assert.match(result.text, /This change is SIMULATED/);
    assert.match(result.text, /Request: CHG-/);
  });

  it("a cancellation: request, then decline, then approval with the simulated refund", async () => {
    const trip = await booked();
    await advance(trip.id, { opKey: "request-cancellation", expectedStage: "done", args: { reason: "The client cancelled the review." } });
    const asked = outbox().filter((row) => (row.kind as string) === "change-request").at(-1)!;
    assert.match(asked.subject, /^Cancellation to approve: /);
    assert.match(asked.text, /Refund \(simulated\): ZAR 29/);

    let mid = outbox().length;
    await advance(trip.id, { opKey: "decline", expectedStage: "approve", note: "Keep it; we will reuse the trip." });
    let rows = outbox().slice(mid);
    assert.deepEqual(kinds(rows), [`change-result→${OWNER}`]);
    assert.match(rows[0].subject, /^Cancellation declined: /);
    assert.match(rows[0].text, /nothing was cancelled, rebooked or charged/);
    assert.equal(tripOf(trip.id).stage, "done");

    await advance(trip.id, { opKey: "request-cancellation", expectedStage: "done", args: { reason: "The client cancelled for good." } });
    mid = outbox().length;
    await advance(trip.id, { opKey: "approve", expectedStage: "approve" });
    rows = outbox().slice(mid);
    const done = rows.find((row) => (row.kind as string) === "change-result")!;
    assert.match(done.subject, /^\[Simulated\] Trip cancelled: /);
    assert.match(done.text, /This cancellation is SIMULATED/);
    assert.match(done.text, /Refund \(simulated\): ZAR 29 860/);
    assert.match(done.text, /Payment reference \(simulated\): RFD-/);
    assert.equal(tripOf(trip.id).status, "cancelled");
  });
});

describe("profile and delegation notices", () => {
  const entry = (action: string, payload: Record<string, unknown>, subject: { kind: AuditLogEntry["subjectKind"]; id: string }): AuditLogEntry =>
    store.appendAudit({ orgId: ORG, actorId: "SYSTEM", actorKind: "system", action, subjectKind: subject.kind, subjectId: subject.id, payload });

  it("profile-incomplete reaches the person, lists what is missing and never a protected value", () => {
    const e = entry("profile:incomplete", { missing: ["travel-document", "date-of-birth"] }, { kind: "user", id: OWNER });
    const { added } = enqueue.buildOutboxChanges(store.db.state, [e], { now: new Date(), publicUrl: "https://safiri.example.test" });
    assert.deepEqual(kinds(added), [`profile-incomplete→${OWNER}`]);
    assert.equal(added[0].subject, "Your traveller profile is incomplete");
    assert.match(added[0].text, /Missing: travel document, date of birth/);
    assert.match(added[0].text, /https:\/\/safiri\.example\.test\/#profile/);
  });

  it("delegation tells the stand-in and the person they stand in for; unknown actions send nothing", () => {
    const e = entry("approval:delegation:created", { delegatorId: MANAGER, delegateId: CFO, from: "2026-12-14", until: "2026-12-18" }, { kind: "user", id: MANAGER });
    const { added } = enqueue.buildOutboxChanges(store.db.state, [e], { now: new Date(), publicUrl: null });
    assert.deepEqual(kinds(added), [`delegation→${CFO}`, `delegation→${MANAGER}`]);
    const toDelegate = added.find((row) => row.recipientId === CFO)!;
    assert.match(toDelegate.subject, /^You are standing in for /);
    assert.match(toDelegate.text, /from 14 Dec 2026 until 18 Dec 2026/);
    const ended = entry("approval:delegation:revoked", { delegatorId: MANAGER, delegateId: CFO }, { kind: "user", id: MANAGER });
    const endRows = enqueue.buildOutboxChanges(store.db.state, [ended], { now: new Date(), publicUrl: null }).added;
    assert.ok(endRows.every((row) => row.subject === "Approval stand-in ended"));

    const unknown = entry("profile:something-else", { missing: ["nationality"] }, { kind: "user", id: OWNER });
    assert.deepEqual(rules.planNotifications([unknown], { trips: store.db.state.trips, users: store.db.state.users }), []);
  });
});
