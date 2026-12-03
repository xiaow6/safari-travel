/**
 * AI-additive guarantee test.
 *
 * Proves: when the AI layer fails (bad contract output / network error /
 * missing key), the trip STILL advances through every stage cleanly via the
 * human view's operations. AI is purely additive — never a blocker.
 *
 * Approach: spawn `next dev` with an UNREACHABLE Zhipu base URL. Every GLM
 * call will fail fast. Then start a trip and walk it through every stage.
 * Assert:
 *   - No HTTP request to /api/trips/* returns 5xx
 *   - Every stage's contractOk is false (AI failed)
 *   - The trip still reaches status=booked / status=cancelled normally
 *   - Audit log contains ai:stage:soft-fail entries
 */

import { strict as assert } from "node:assert";
import { describe, it, before, after } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 3218;
const BASE = `http://localhost:${PORT}`;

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
  // Use a key that's syntactically valid (so getGLM() returns a client) but
  // point at an unroutable address so every chat call fails.
  server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "development",
      ZHIPU_API_KEY: "x.fake",
      ZHIPU_BASE_URL: "http://127.0.0.1:1/", // port 1 is unbindable
    },
  });
  server.stderr?.on("data", (b) => {
    const s = b.toString();
    if (s.toLowerCase().includes("fatal")) process.stderr.write(`[next:${PORT}] ${s}`);
  });
  await waitReady(60_000);
});

after(async () => {
  if (server) {
    server.kill("SIGTERM");
    await sleep(400);
    if (!server.killed) server.kill("SIGKILL");
  }
});

async function post(path: string, body: unknown) {
  const r = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null), text: await r.text().catch(() => "") };
}

async function get(path: string) {
  const r = await fetch(`${BASE}${path}`);
  return { status: r.status, json: await r.json().catch(() => null) };
}

describe("AI-additive guarantee", () => {
  it("walks a booking trip to status=booked even when GLM is unreachable", async () => {
    const start = await post("/api/trips/start", {
      prompt: "Day trip to Durban for Sipho",
      pipeline: "booking",
      tripSeed: {
        destination: "Durban",
        bookings: [
          { kind: "flight", vendor: "FlySafair", reference: "FA204", amountZar: 920, vatZar: 120, metadata: {} },
          { kind: "flight", vendor: "FlySafair", reference: "FA245", amountZar: 920, vatZar: 120, metadata: {} },
        ],
      },
    });
    assert.equal(start.status, 200, `expected 200 even with broken GLM, got ${start.status}: ${(start.json as { error?: string })?.error}`);
    const trip = (start.json as { trip: { id: string; stage: string; stageOutputs: Array<{ contractOk: boolean }> } }).trip;
    assert.equal(trip.stage, "plan");

    // The Plan stage output should exist with contractOk=false (AI failed).
    assert.equal(trip.stageOutputs.length, 1);
    assert.equal(trip.stageOutputs[0].contractOk, false, "AI's Plan output should have failed soft");

    // Walk every step. None should block.
    const steps: Array<[string, string]> = [
      ["plan", "confirm-plan"],
      ["approve", "approve"],
      ["search", "confirm-cart"],
      ["book", "advance-to-pay"],
      ["pay", "advance-to-distribute"],
      ["distribute", "finish"],
    ];
    let t = trip as any;
    for (const [stage, opKey] of steps) {
      assert.equal(t.stage, stage, `expected stage=${stage}, got ${t.stage}`);
      const r = await post(`/api/trips/${trip.id}/advance`, { opKey });
      assert.equal(r.status, 200, `advance ${stage}/${opKey} failed: ${(r.json as { error?: string })?.error}`);
      t = (r.json as { trip: any }).trip;
    }
    assert.equal(t.stage, "done");
    assert.equal(t.status, "booked");

    // Every stage output should be soft-failed (contractOk=false).
    for (const out of t.stageOutputs) {
      assert.equal(out.contractOk, false, `stage ${out.stage} should have soft-failed`);
    }

    // Audit chain still valid.
    const audit = await get("/api/audit?limit=50");
    const j = audit.json as { chainOk: boolean; entries: Array<{ action: string }> };
    assert.equal(j.chainOk, true, "audit chain remained intact through AI failures");
    const softFails = j.entries.filter((e) => e.action.startsWith("ai:stage:soft-fail")).length;
    assert.ok(softFails > 0, `expected soft-fail audit entries, got ${softFails}`);
  });
});
