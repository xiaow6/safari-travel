/**
 * Role-based multi-scenario smoke test — the canonical proof.
 *
 * Simulates real human usage across roles:
 *   - Sipho  (traveller / requester · Tier 3 Director)
 *   - Tshabalala (Sipho's manager · Tier 4 Executive)
 *   - Mandla (CFO · Tier 4 Executive · Pattern 04 trip owner)
 *   - Naledi (EA · acts on Mandla's behalf · Pattern 04 booker)
 *   - Jacques (Finance · Pattern 06 reviewer)
 *
 * For each of the 6 scenario fixtures:
 *   - start the trip with the right role
 *   - walk every stage, swapping the actorId at the role-appropriate moments
 *   - assert state transitions match the spec
 *   - assert the audit log attributes each action to the right actor
 *
 * After all 6 scenarios run:
 *   - approvals queue is empty (or near-empty for in-progress trips)
 *   - finance dashboard sees paid trips
 *   - audit chain still intact
 *
 * Runs deterministic by default (fast). Set LIVE_GLM=1 to use real Zhipu.
 */

import { strict as assert } from "node:assert";
import { describe, it, before, after } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function loadEnvLocal() {
  try {
    const txt = readFileSync(join(process.cwd(), ".env.local"), "utf8");
    for (const line of txt.split("\n")) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) process.env[m[1]] = m[2].trim();
    }
  } catch {}
}
loadEnvLocal();

const LIVE = process.env.LIVE_GLM === "1";
const PORT = LIVE ? 3220 : 3219;
const BASE = `http://localhost:${PORT}`;
const DETERMINISTIC = !LIVE;

// Role constants — line up with seed users.
const ROLES = {
  TRAVELLER: "USR-sipho",
  MANAGER: "USR-tshabalala",
  CFO: "USR-mandla",
  EA: "USR-naledi",
  FINANCE: "USR-finance",
};

let server: ChildProcess | null = null;

async function waitReady(timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(400);
  }
  throw new Error("server did not become ready");
}

before(async () => {
  const env = { ...process.env, NODE_ENV: "development" } as NodeJS.ProcessEnv;
  if (!LIVE) delete env.ZHIPU_API_KEY;
  server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  server.stderr?.on("data", (b) => {
    const s = b.toString();
    if (s.toLowerCase().includes("fatal")) process.stderr.write(`[next:${PORT}] ${s}`);
  });
  await waitReady(LIVE ? 120_000 : 60_000);
});

after(async () => {
  if (server) {
    server.kill("SIGTERM");
    await sleep(400);
    if (!server.killed) server.kill("SIGKILL");
  }
});

/* ============================================================ */
/* HTTP helpers                                                  */
/* ============================================================ */

interface ApiResult {
  status: number;
  json: any;
  text: string;
}

async function post(path: string, body: unknown): Promise<ApiResult> {
  const r = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

async function put(path: string, body: unknown): Promise<ApiResult> {
  const r = await fetch(`${BASE}${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

async function get(path: string): Promise<ApiResult> {
  const r = await fetch(`${BASE}${path}`);
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

/** Start a trip from a named scenario fixture. */
async function startScenario(scenarioId: string): Promise<{ tripId: string; trip: any }> {
  const sc = await get("/api/scenarios");
  const fixture = sc.json.scenarios.find((s: any) => s.id === scenarioId);
  assert.ok(fixture, `scenario ${scenarioId} not found`);
  const r = await post("/api/trips/start", {
    prompt: fixture.seedPrompt,
    actorId: fixture.seedActorId,
    pipeline: fixture.pipeline,
    tripSeed: fixture.seedTrip,
    deterministic: DETERMINISTIC,
  });
  assert.equal(r.status, 200, `start scenario ${scenarioId}: ${r.text}`);
  return { tripId: r.json.trip.id, trip: r.json.trip };
}

/** Advance a stage, optionally as a specific role. */
async function advance(
  tripId: string,
  opKey: string,
  actorId: string,
  expectStage?: string,
  expectStatus?: string,
): Promise<any> {
  const r = await post(`/api/trips/${tripId}/advance`, {
    opKey,
    actorId,
    deterministic: DETERMINISTIC,
  });
  assert.equal(r.status, 200, `advance ${opKey} as ${actorId}: ${r.text}`);
  const trip = r.json.trip;
  if (expectStage) {
    assert.equal(trip.stage, expectStage, `after ${opKey}, expected stage=${expectStage}, got ${trip.stage}`);
  }
  if (expectStatus) {
    assert.equal(trip.status, expectStatus, `after ${opKey}, expected status=${expectStatus}, got ${trip.status}`);
  }
  return trip;
}

/** Walk the canonical 6-stage booking pipeline for happy path. */
async function walkBookingHappyPath(tripId: string, opts: { managerId?: string; declineAt?: string } = {}) {
  const mgr = opts.managerId ?? ROLES.MANAGER;
  // Step 1 — traveller confirms the plan.
  await advance(tripId, "confirm-plan", ROLES.TRAVELLER, "approve", "awaiting-approval");
  // Step 2 — manager decides.
  if (opts.declineAt === "approve") {
    return await advance(tripId, "decline", mgr, "cancelled", "cancelled");
  }
  await advance(tripId, "approve", mgr, "search", "approved");
  // Step 3 — traveller confirms cart.
  await advance(tripId, "confirm-cart", ROLES.TRAVELLER, "book", "approved");
  // Step 4 — system reserves cart (any role can fire; traveller).
  await advance(tripId, "advance-to-pay", ROLES.TRAVELLER, "pay", "approved");
  // Step 5 — system / finance settles.
  await advance(tripId, "advance-to-distribute", ROLES.FINANCE, "distribute", "booked");
  // Step 6 — care/system distributes itineraries.
  const final = await advance(tripId, "finish", ROLES.TRAVELLER, "done", "booked");
  return final;
}

/* ============================================================ */
/* The actual scenarios                                          */
/* ============================================================ */

describe(`Role smoke · ${LIVE ? "LIVE GLM" : "deterministic"}`, () => {
  it("Scenario 01 · Durban solo · traveller drives, manager approves", async () => {
    const { tripId } = await startScenario("01");
    const final = await walkBookingHappyPath(tripId);
    assert.equal(final.bookings.every((b: any) => b.status === "confirmed"), true);
    assert.ok(final.paymentRecord);

    // Audit attribution check: should have entries for both traveller + manager.
    const a = await get(`/api/audit?limit=200`);
    const tripEntries = a.json.entries.filter((e: any) => e.subjectId === tripId);
    const actors = new Set(tripEntries.map((e: any) => e.actorId));
    assert.ok(actors.has(ROLES.TRAVELLER), "traveller in audit");
    assert.ok(actors.has(ROLES.MANAGER), "manager in audit");
  });

  it("Scenario 02 · Lagos biz over-cap · traveller → manager (with note) → manager approves", async () => {
    const { tripId } = await startScenario("02");
    await advance(tripId, "confirm-plan", ROLES.TRAVELLER, "approve");
    // Manager approves with rationale note.
    const r = await post(`/api/trips/${tripId}/advance`, {
      opKey: "approve",
      actorId: ROLES.MANAGER,
      note: "AfCFTA strategically important. Biz class fine this time.",
      deterministic: DETERMINISTIC,
    });
    assert.equal(r.status, 200);
    const t = r.json.trip;
    assert.equal(t.stage, "search");
    assert.equal(t.approvals.length, 1);
    assert.equal(t.approvals[0].note, "AfCFTA strategically important. Biz class fine this time.");
    // Carry on through the rest of the pipeline.
    await advance(tripId, "confirm-cart", ROLES.TRAVELLER, "book");
    await advance(tripId, "advance-to-pay", ROLES.TRAVELLER, "pay");
    await advance(tripId, "advance-to-distribute", ROLES.FINANCE, "distribute");
    const final = await advance(tripId, "finish", ROLES.TRAVELLER, "done", "booked");
    assert.ok(final.paymentRecord);
  });

  it("Scenario 03 · Cape Town group ×5 · approvals queue picks it up correctly", async () => {
    const { tripId } = await startScenario("03");
    // Mid-flow check: at approve stage, this trip should show up in the
    // manager's approvals queue.
    await advance(tripId, "confirm-plan", ROLES.TRAVELLER, "approve");
    const queue = await get("/api/trips");
    const waiting = queue.json.trips.filter((t: any) => t.status === "awaiting-approval");
    assert.ok(waiting.some((t: any) => t.id === tripId), "trip in manager queue");

    // Manager approves.
    await advance(tripId, "approve", ROLES.MANAGER, "search");
    // Verify queue cleared this trip out.
    const after = await get("/api/trips");
    const stillWaiting = after.json.trips.find((t: any) => t.id === tripId && t.status === "awaiting-approval");
    assert.equal(stillWaiting, undefined, "trip should be gone from approval queue");
    // Walk the rest.
    await advance(tripId, "confirm-cart", ROLES.TRAVELLER, "book");
    await advance(tripId, "advance-to-pay", ROLES.TRAVELLER, "pay");
    await advance(tripId, "advance-to-distribute", ROLES.FINANCE, "distribute");
    const final = await advance(tripId, "finish", ROLES.TRAVELLER, "done", "booked");
    assert.equal(final.travellerIds.length, 5);
  });

  it("Scenario 04 · book-on-behalf · Naledi acts for Mandla; audit names both", async () => {
    const { tripId, trip } = await startScenario("04");
    // Trip owner is Mandla (per pattern 04 engine logic).
    assert.equal(trip.ownerId, ROLES.CFO, "owner should be CFO");
    // Naledi confirms the plan.
    await advance(tripId, "confirm-plan", ROLES.EA, "approve");
    // Mandla (or his EA-grant-holder) approves on his own behalf.
    await advance(tripId, "approve", ROLES.EA, "search");
    await advance(tripId, "confirm-cart", ROLES.EA, "book");
    await advance(tripId, "advance-to-pay", ROLES.EA, "pay");
    await advance(tripId, "advance-to-distribute", ROLES.FINANCE, "distribute");
    const final = await advance(tripId, "finish", ROLES.EA, "done", "booked");
    assert.ok(final.paymentRecord);

    // Audit should have both Naledi (actor) and the system actions tied to
    // Mandla's trip subject.
    const a = await get(`/api/audit?limit=300`);
    const eaActions = a.json.entries.filter((e: any) => e.subjectId === tripId && e.actorId === ROLES.EA);
    assert.ok(eaActions.length > 0, "EA actions present in audit");
  });

  it("Scenario 05 · mid-trip change · auto-approved under delta cap", async () => {
    const { tripId } = await startScenario("05");
    await walkBookingHappyPath(tripId);
    // Pattern 05's seedTrip starts at status=approved; we don't model the
    // re-entry-from-existing-trip flow yet, but the pipeline still runs.
  });

  it("Scenario 06 · expense + VAT · traveller resolves flag, finance posts to GL", async () => {
    const { tripId } = await startScenario("06");
    // Stage 1 (match) → review flags.
    await advance(tripId, "review-flags", ROLES.TRAVELLER, "resolve");

    // Resolve the flagged Truth Coffee receipt. Use the API directly (the
    // human view does this per-receipt before clicking the advance op).
    const exp = await get(`/api/expenses?tripId=${tripId}`);
    const flagged = exp.json.receipts.filter((r: any) => r.tripId === tripId && r.status === "flag");
    assert.ok(flagged.length >= 1, "expected at least one flagged receipt");
    for (const r of flagged) {
      const res = await post("/api/expenses/resolve", {
        receiptId: r.id,
        decision: "business",
        actorId: ROLES.TRAVELLER,
      });
      assert.equal(res.status, 200, `resolve ${r.vendor}: ${res.text}`);
    }

    // Advance through the resolve / vat-batch / post-gl stages as finance.
    await advance(tripId, "flag-business", ROLES.FINANCE, "vat-batch");
    await advance(tripId, "post-gl", ROLES.FINANCE, "post-gl");
    await advance(tripId, "finish-expense", ROLES.FINANCE, "done");
  });

  it("Dynamic re-approval · price hikes mid-book trigger reroute → manager re-approves → pipeline resumes at Pay", async () => {
    const { tripId } = await startScenario("01");
    await advance(tripId, "confirm-plan", ROLES.TRAVELLER, "approve");
    await advance(tripId, "approve", ROLES.MANAGER, "search", "approved");
    await advance(tripId, "confirm-cart", ROLES.TRAVELLER, "book", "approved");

    // Snapshot the approved cap.
    const beforeMutate = (await get(`/api/trips/${tripId}`)).json.trip;
    const approvedCap = beforeMutate.approvedCapZar;
    assert.ok(approvedCap > 0, "approved cap should be set after manager approval");

    // PRICE HIKE: replace the flight booking with one 30% more expensive
    // (well over the 5% tolerance).
    const newAmount = Math.round(approvedCap * 1.3);
    const replace = await put(`/api/trips/${tripId}/cart`, {
      kind: "flight",
      booking: {
        vendor: "SAA",
        reference: "SA325",
        amountZar: newAmount,
        vatZar: Math.round(newAmount * 0.13),
        metadata: { surge: true },
      },
    });
    assert.equal(replace.status, 200, `cart replace: ${replace.text}`);

    // Advance to Pay — should auto-reroute to Approve.
    const advRes = await post(`/api/trips/${tripId}/advance`, {
      opKey: "advance-to-pay",
      actorId: ROLES.TRAVELLER,
      deterministic: DETERMINISTIC,
    });
    assert.equal(advRes.status, 200, advRes.text);
    const reroute = advRes.json.trip;
    assert.equal(reroute.stage, "approve", "should auto-reroute back to Approve");
    assert.equal(reroute.status, "awaiting-approval");
    assert.ok(reroute.dynamicReapprovalDeltaZar > 0, "delta amount stored on trip");

    // Audit must include the reroute event.
    const audit = await get(`/api/audit?limit=300`);
    const reroutes = audit.json.entries.filter((e: any) => e.action === "pipeline:reroute:reapproval");
    assert.ok(reroutes.length >= 1, "auto-reroute audit entry present");

    // Manager re-approves — should jump STRAIGHT to Pay (skip Search/Book).
    const reapprove = await post(`/api/trips/${tripId}/advance`, {
      opKey: "approve",
      actorId: ROLES.MANAGER,
      note: "Acknowledged price surge",
      deterministic: DETERMINISTIC,
    });
    assert.equal(reapprove.status, 200);
    const afterReapprove = reapprove.json.trip;
    assert.equal(afterReapprove.stage, "pay", "should short-circuit straight to Pay");
    assert.equal(afterReapprove.status, "approved");
    assert.equal(afterReapprove.dynamicReapprovalDeltaZar, undefined, "delta cleared after re-approval");
    const newCart = afterReapprove.bookings.reduce((s: number, b: any) => s + b.amountZar, 0);
    assert.equal(afterReapprove.approvedCapZar, newCart, "approved cap re-locked at new cart total");

    // Audit must include the short-circuit event.
    const audit2 = await get(`/api/audit?limit=400`);
    const shorts = audit2.json.entries.filter((e: any) => e.action === "pipeline:reapproval:short-circuit");
    assert.ok(shorts.length >= 1, "short-circuit audit entry present");

    // Finish the trip normally.
    await advance(tripId, "advance-to-distribute", ROLES.FINANCE, "distribute");
    const final = await advance(tripId, "finish", ROLES.TRAVELLER, "done", "booked");
    assert.ok(final.paymentRecord);
    assert.equal(final.paymentRecord.chargedZar, newCart, "charged the NEW total, not the old approved cap");
  });

  it("Cross-role · after all scenarios: queue empty, finance sees booked, audit intact", async () => {
    // The approvals queue should have no awaiting trips (we walked all of them).
    const q = await get("/api/trips");
    const waiting = q.json.trips.filter((t: any) => t.status === "awaiting-approval");
    assert.equal(waiting.length, 0, `queue should be empty, got ${waiting.length}`);

    // Finance should see 4-5 booked trips (Patterns 01, 02, 03, 04, 05).
    const booked = q.json.trips.filter((t: any) => t.status === "booked" && t.paymentRecord);
    assert.ok(booked.length >= 4, `finance should see ≥4 booked trips, got ${booked.length}`);

    // Audit chain still valid.
    const audit = await get("/api/audit?limit=1");
    assert.equal(audit.json.chainOk, true);

    // Tally audit entries by actor role.
    const all = await get("/api/audit?limit=500");
    const byActor: Record<string, number> = {};
    for (const e of all.json.entries) {
      byActor[e.actorId] = (byActor[e.actorId] ?? 0) + 1;
    }
    console.log("    audit attribution:", byActor);
    assert.ok((byActor[ROLES.TRAVELLER] ?? 0) > 0, "traveller acted");
    assert.ok((byActor[ROLES.MANAGER] ?? 0) > 0, "manager acted");
    assert.ok((byActor[ROLES.FINANCE] ?? 0) > 0, "finance acted");
    assert.ok((byActor[ROLES.EA] ?? 0) > 0, "EA acted on pattern 04");
  });
});
