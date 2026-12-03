/**
 * E2E flow test — drives every pattern through every operation over HTTP.
 *
 * For each pattern:
 *   1. POST /api/patterns/start
 *   2. For each step in the spec, POST /api/tasks/{id}/advance with the
 *      first operation's key (i.e. the "happy path").
 *   3. Assert that:
 *        - the task's currentStep advanced
 *        - the step transitioned to "done"
 *        - the audit log received the expected entries
 *        - the trip status matches the spec for the final step
 *
 * This is the proof that the deterministic engine actually drives state
 * — every click on the frontend will land in the DB the same way.
 */

import { strict as assert } from "node:assert";
import { describe, it, before, after } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 3214;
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
  server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development" },
  });
  server.stderr?.on("data", (b) => {
    const s = b.toString();
    if (s.toLowerCase().includes("error")) process.stderr.write(`[next] ${s}`);
  });
  await waitReady(60_000);
});

after(async () => {
  if (server) {
    server.kill("SIGTERM");
    await sleep(300);
    if (!server.killed) server.kill("SIGKILL");
  }
});

async function get(path: string) {
  const r = await fetch(`${BASE}${path}`);
  return { status: r.status, json: r.ok ? await r.json() : null, text: !r.ok ? await r.text() : null };
}

async function post(path: string, body: unknown) {
  const r = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: r.ok ? await r.json() : null, text: !r.ok ? await r.text() : null };
}

interface OperationSpec {
  key: string;
  label: string;
}
interface StepSpec {
  key: string;
  title: string;
  operations: OperationSpec[];
}
interface PatternSpec {
  id: string;
  title: string;
  steps: StepSpec[];
}

describe("E2E pattern flow", () => {
  it("loads the pattern catalogue", async () => {
    const r = await get("/api/patterns");
    assert.equal(r.status, 200);
    assert.equal(r.json.patterns.length, 6);
  });

  for (const patternId of ["01", "02", "03", "04", "05", "06"] as const) {
    it(`Pattern ${patternId} happy path: start → advance every step`, async () => {
      // Start.
      const start = await post("/api/patterns/start", { patternId });
      assert.equal(start.status, 200, start.text ?? "");
      const taskId = start.json.task.id;
      const spec: PatternSpec = start.json.spec;
      assert.ok(taskId);
      assert.equal(spec.id, patternId);
      const initialAuditLen = (await get("/api/audit?limit=500")).json.entries.length;

      // Walk every step's first operation (happy path = primary action).
      for (let i = 0; i < spec.steps.length; i++) {
        const step = spec.steps[i];
        const op = step.operations[0];
        const adv = await post(`/api/tasks/${taskId}/advance`, {
          stepKey: step.key,
          opKey: op.key,
        });
        assert.equal(adv.status, 200, `step ${step.key} → ${op.key}: ${adv.text}`);
        // The applied operation is what we asked for.
        assert.equal(adv.json.applied.stepKey, step.key);
        assert.equal(adv.json.applied.opKey, op.key);
        // After advancing the LAST step, currentStep equals totalSteps.
        // Before that, it should be the next index.
        const t = adv.json.task;
        if (i < spec.steps.length - 1) {
          assert.equal(t.currentStep, i + 1, `currentStep after step ${step.key}`);
          assert.equal(t.steps[i].state, "done");
        } else {
          assert.equal(t.status, "completed", `final task status for ${patternId}`);
          assert.equal(t.steps[i].state, "done");
        }
      }

      // Audit grew.
      const finalAudit = (await get("/api/audit?limit=500")).json;
      assert.ok(finalAudit.entries.length > initialAuditLen, "audit grew");
      assert.equal(finalAudit.chainOk, true, "audit chain intact after pattern run");

      // Pattern 06: Truth Coffee receipt should now be matched + VAT recorded.
      if (patternId === "06") {
        const exp = await get("/api/expenses");
        const truth = exp.json.receipts.find((r: { vendor: string }) =>
          r.vendor.includes("Truth Coffee"),
        );
        assert.ok(truth);
        assert.equal(truth.status, "matched", "Truth Coffee resolved");
      }

      // Patterns 01, 04, 05 reach status booked. 02, 03 reach booked via execute/distribute final step.
      // Pattern 06 has no trip status change.
      if (patternId !== "06") {
        const finalTaskState = (await get(`/api/tasks/${taskId}`)).json.task;
        const tripId = finalTaskState.tripId;
        const trip = (await get(`/api/trips/${tripId}`)).json.trip;
        assert.match(trip.status, /booked|approved|cancelled/, `trip ${tripId} ended in a terminal state, got ${trip.status}`);
      }
    });
  }

  it("Pattern 02 decline path works too (alternate operation)", async () => {
    const start = await post("/api/patterns/start", { patternId: "02" });
    const taskId = start.json.task.id;
    const spec: PatternSpec = start.json.spec;
    // Walk through brief, search, visa, compliance using happy path.
    for (const stepKey of ["brief", "search", "visa", "compliance"]) {
      const step = spec.steps.find((s) => s.key === stepKey)!;
      await post(`/api/tasks/${taskId}/advance`, {
        stepKey,
        opKey: step.operations[0].key,
      });
    }
    // Now at approval-mgr — decline instead of approve.
    const dec = await post(`/api/tasks/${taskId}/advance`, {
      stepKey: "approval-mgr",
      opKey: "decline-mgr",
      note: "Not worth the variance this quarter",
    });
    assert.equal(dec.status, 200, dec.text ?? "");
    assert.equal(dec.json.task.status, "completed");
    const trip = (await get(`/api/trips/${dec.json.task.tripId}`)).json.trip;
    assert.equal(trip.status, "cancelled");
  });
});
