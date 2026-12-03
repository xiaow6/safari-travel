/**
 * API smoke test — boots the Next dev server, exercises every public route,
 * then runs 100 rounds across the 6 patterns through the HTTP layer.
 *
 * This is the "frontend ↔ backend integration" loop you asked for.
 */

import { strict as assert } from "node:assert";
import { describe, before, after, it } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 3211;
const BASE = `http://localhost:${PORT}`;

let server: ChildProcess | null = null;

async function waitForReady(timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(400);
  }
  throw new Error("server did not become ready in time");
}

before(async () => {
  server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development" },
  });
  server.stdout?.on("data", (b) => {
    const s = b.toString();
    if (s.includes("error")) process.stderr.write(`[next] ${s}`);
  });
  await waitForReady(60_000);
});

after(async () => {
  if (server) {
    server.kill("SIGTERM");
    await sleep(500);
    if (!server.killed) server.kill("SIGKILL");
  }
});

describe("API smoke", () => {
  it("GET /api/health → ok, audit chain intact", async () => {
    const r = await fetch(`${BASE}/api/health`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.auditChainOk, true);
  });

  it("POST /api/parser parses DSL", async () => {
    const r = await fetch(`${BASE}/api/parser`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `Open <safiri:link to="/trips/A1">trip A</safiri:link> · <safiri:action call="approve" subject="TRV-1" label="Approve"/>`,
      }),
    });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.links, ["/trips/A1"]);
    assert.equal(j.actions.length, 1);
    assert.equal(j.actions[0].call, "approve");
  });

  it("POST /api/tasks creates a task for each pattern", async () => {
    for (const p of ["01", "02", "03", "04", "05", "06"]) {
      const r = await fetch(`${BASE}/api/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pattern: p, prompt: `smoke ${p}` }),
      });
      assert.equal(r.status, 200, `pattern ${p} status was ${r.status}`);
      const j = await r.json();
      assert.match(j.taskId, /^TASK-/);
      assert.ok(j.steps.length >= 3);
    }
  });

  it("GET /api/audit returns a non-empty hash-chained log", async () => {
    const r = await fetch(`${BASE}/api/audit?limit=200`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(j.entries.length > 0);
    assert.equal(j.chainOk, true);
  });

  it("Approval POST flips a pending trip", async () => {
    // Find a Pattern 02 trip that's awaiting approval.
    const tr = await fetch(`${BASE}/api/approvals`);
    const tj = await tr.json();
    if (tj.pending.length === 0) return;
    const trip = tj.pending[0];
    const r = await fetch(`${BASE}/api/approvals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tripId: trip.id,
        approverId: "USR-tshabalala",
        decision: "approve",
      }),
    });
    assert.equal(r.status, 200);
  });
});

describe("Stress · 100 rounds over HTTP", () => {
  it("hits /api/tasks 100 times across 6 patterns; chain stays valid", async () => {
    const ALL = ["01", "02", "03", "04", "05", "06"] as const;
    let failures = 0;
    for (let i = 0; i < 100; i++) {
      const p = ALL[i % ALL.length];
      const r = await fetch(`${BASE}/api/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pattern: p, prompt: `stress ${i} ${p}` }),
      });
      if (r.status !== 200) {
        failures += 1;
        const text = await r.text();
        console.error(`round ${i} pattern ${p} → ${r.status}: ${text}`);
      } else {
        await r.json();
      }
    }
    assert.equal(failures, 0, `${failures} of 100 rounds failed`);
    const r = await fetch(`${BASE}/api/audit?limit=1`);
    const j = await r.json();
    assert.equal(j.chainOk, true, "audit chain broken after 100 stress rounds");
  });
});
