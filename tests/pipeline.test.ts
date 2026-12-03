/**
 * Pipeline E2E test.
 *
 * Spawns `next dev`, drives a Trip through every stage on the wire (HTTP).
 *
 * Two test suites:
 *   1. Deterministic — always runs. Server runs without ZHIPU_API_KEY, so the
 *      runner falls back to canned DSL. Every contract still validates.
 *   2. Live GLM — runs only when ZHIPU_API_KEY is set. One full booking trip
 *      with the real model.
 */

import { strict as assert } from "node:assert";
import { describe, it, before, after } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PORT_DET = 3215;
const BASE_DET = `http://localhost:${PORT_DET}`;
const PORT_LIVE = 3216;
const BASE_LIVE = `http://localhost:${PORT_LIVE}`;

function loadEnvLocal(): boolean {
  try {
    const txt = readFileSync(join(process.cwd(), ".env.local"), "utf8");
    for (const line of txt.split("\n")) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) process.env[m[1]] = m[2].trim();
    }
  } catch {}
  return Boolean(process.env.ZHIPU_API_KEY);
}
const hasKey = loadEnvLocal();

async function waitReady(base: string, timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(400);
  }
  throw new Error(`server ${base} did not become ready`);
}

function spawnServer(port: number, withKey: boolean): ChildProcess {
  const env = { ...process.env, NODE_ENV: "development" } as NodeJS.ProcessEnv;
  if (!withKey) delete env.ZHIPU_API_KEY;
  const server = spawn("npx", ["next", "dev", "-p", String(port)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  server.stderr?.on("data", (b) => {
    const s = b.toString();
    if (s.toLowerCase().includes("error")) process.stderr.write(`[next:${port}] ${s}`);
  });
  return server;
}

async function killServer(server: ChildProcess | null) {
  if (!server) return;
  server.kill("SIGTERM");
  await sleep(400);
  if (!server.killed) server.kill("SIGKILL");
}

async function post(base: string, path: string, body: unknown) {
  const r = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch {}
  return { status: r.status, json: parsed, text };
}

async function get(base: string, path: string) {
  const r = await fetch(`${base}${path}`);
  const text = await r.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch {}
  return { status: r.status, json: parsed, text };
}

interface TripResp {
  trip: {
    id: string;
    stage: string;
    status: string;
    bookings: Array<{ kind: string; vendor: string; reference?: string; status?: string }>;
    approvals: unknown[];
    stageOutputs: Array<{ stage: string; dsl: string; contractOk: boolean }>;
    paymentRecord?: { reference: string; chargedZar: number };
    dynamicReapprovalDeltaZar?: number;
    approvedCapZar?: number;
  };
}

/* ============================================================ */
/* Suite 1 — Deterministic pipeline (no GLM)                     */
/* ============================================================ */

describe("Pipeline E2E · deterministic", () => {
  let server: ChildProcess | null = null;

  before(async () => {
    server = spawnServer(PORT_DET, /* withKey */ false);
    await waitReady(BASE_DET, 60_000);
  });
  after(() => killServer(server));

  it("walks a booking trip from prompt to status=booked", async () => {
    const start = await post(BASE_DET, "/api/trips/start", {
      prompt: "Day trip to Durban tomorrow for Sipho.",
      pipeline: "booking",
      deterministic: true,
      tripSeed: {
        destination: "Durban",
        bookings: [
          { kind: "flight", vendor: "FlySafair", amountZar: 920, vatZar: 120, metadata: {} },
          { kind: "flight", vendor: "FlySafair", amountZar: 920, vatZar: 120, metadata: {} },
        ],
      },
    });
    assert.equal(start.status, 200, start.text);
    const t0 = (start.json as TripResp).trip;
    assert.equal(t0.stage, "plan");
    assert.equal(t0.stageOutputs.length, 1);
    assert.equal(t0.stageOutputs[0].contractOk, true);

    // Confirm plan → moves to approve
    let r = await post(BASE_DET, `/api/trips/${t0.id}/advance`, { opKey: "confirm-plan", deterministic: true });
    assert.equal(r.status, 200, r.text);
    let t = (r.json as TripResp).trip;
    assert.equal(t.stage, "approve");
    assert.equal(t.status, "awaiting-approval");

    // Approve
    r = await post(BASE_DET, `/api/trips/${t.id}/advance`, { opKey: "approve", deterministic: true });
    assert.equal(r.status, 200, r.text);
    t = (r.json as TripResp).trip;
    assert.equal(t.stage, "search");
    assert.equal(t.status, "approved");
    assert.equal(t.approvals.length, 1);

    // Search → confirm cart
    r = await post(BASE_DET, `/api/trips/${t.id}/advance`, { opKey: "confirm-cart", deterministic: true });
    assert.equal(r.status, 200, r.text);
    t = (r.json as TripResp).trip;
    assert.equal(t.stage, "book");

    // Book → advance to pay
    r = await post(BASE_DET, `/api/trips/${t.id}/advance`, { opKey: "advance-to-pay", deterministic: true });
    assert.equal(r.status, 200, r.text);
    t = (r.json as TripResp).trip;
    assert.equal(t.stage, "pay");

    // Pay → send itineraries
    r = await post(BASE_DET, `/api/trips/${t.id}/advance`, { opKey: "advance-to-distribute", deterministic: true });
    assert.equal(r.status, 200, r.text);
    t = (r.json as TripResp).trip;
    assert.equal(t.stage, "distribute");

    // Distribute → finish
    r = await post(BASE_DET, `/api/trips/${t.id}/advance`, { opKey: "finish", deterministic: true });
    assert.equal(r.status, 200, r.text);
    t = (r.json as TripResp).trip;
    assert.equal(t.stage, "done");
    assert.equal(t.status, "booked");

    // Every stage's output recorded.
    assert.ok(t.stageOutputs.length >= 5, `expected ≥5 stage outputs, got ${t.stageOutputs.length}`);
    for (const s of t.stageOutputs) {
      assert.equal(s.contractOk, true, `stage ${s.stage} contract failed`);
    }

    // Audit chain intact.
    const audit = await get(BASE_DET, "/api/audit?limit=1");
    assert.equal((audit.json as { chainOk: boolean }).chainOk, true);
  });

  it("decline path: approve stage → trip.cancelled, no further stages", async () => {
    const start = await post(BASE_DET, "/api/trips/start", {
      prompt: "Test decline.",
      pipeline: "booking",
      deterministic: true,
      tripSeed: {
        destination: "Cape Town",
        bookings: [{ kind: "flight", vendor: "SAA", amountZar: 50000, vatZar: 6500, metadata: {} }],
      },
    });
    const t0 = (start.json as TripResp).trip;
    await post(BASE_DET, `/api/trips/${t0.id}/advance`, { opKey: "confirm-plan", deterministic: true });
    const r = await post(BASE_DET, `/api/trips/${t0.id}/advance`, { opKey: "decline", deterministic: true });
    assert.equal(r.status, 200, r.text);
    const t = (r.json as TripResp).trip;
    assert.equal(t.stage, "cancelled");
    assert.equal(t.status, "cancelled");
  });
});

/* ============================================================ */
/* Suite 2 — Live GLM                                            */
/* ============================================================ */

describe("Pipeline E2E · live GLM", () => {
  if (!hasKey) {
    it("[skipped — ZHIPU_API_KEY not set]", { skip: "no key" }, () => {});
    return;
  }

  let server: ChildProcess | null = null;

  before(async () => {
    server = spawnServer(PORT_LIVE, /* withKey */ true);
    await waitReady(BASE_LIVE, 90_000);
  });
  after(() => killServer(server));

  it("PLAN stage: real GLM call produces a contract-passing DSL", async () => {
    const start = await post(BASE_LIVE, "/api/trips/start", {
      prompt: "Plan a one-day trip to Durban tomorrow for Sipho. Out by 06:00, back by 19:30. Cost centre RISK-OPS-2026.",
      pipeline: "booking",
      strict: true,
      tripSeed: {
        destination: "Durban",
        bookings: [
          { kind: "flight", vendor: "FlySafair", reference: "FA204", amountZar: 920, vatZar: 120, metadata: { from: "JNB", to: "DUR" } },
          { kind: "flight", vendor: "FlySafair", reference: "FA245", amountZar: 920, vatZar: 120, metadata: { from: "DUR", to: "JNB" } },
        ],
      },
    });
    if (start.status !== 200) {
      console.error("Live PLAN failed:", start.status, start.text.slice(0, 1000));
    }
    assert.equal(start.status, 200, start.text);
    const t = (start.json as TripResp).trip;
    assert.equal(t.stage, "plan");
    assert.equal(t.stageOutputs.length, 1);
    assert.equal(t.stageOutputs[0].contractOk, true);
    assert.ok(t.stageOutputs[0].dsl.length > 50, "DSL is non-trivial");
    assert.match(t.stageOutputs[0].dsl, /safiri:action[^>]+confirm-plan/, "PLAN must surface confirm-plan");
  });
});
