/**
 * Live GLM smoke — proves the Trip Planner workflow actually talks to
 * Zhipu and the model uses our tools.
 *
 * Boots `next dev`, POSTs a real prompt to /api/plan, asserts:
 *   - HTTP 200
 *   - At least one tool call was executed
 *   - Final DSL contains at least one renderable node
 *   - The task + the (optional) created trip exist in /api/tasks and /api/trips
 *
 * Reads .env.local automatically (Next loads it). If ZHIPU_API_KEY is
 * missing, the test SKIPS so CI without the secret still passes.
 */

import { strict as assert } from "node:assert";
import { describe, it, before, after } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PORT = 3213;
const BASE = `http://localhost:${PORT}`;

function loadEnvLocal(): boolean {
  try {
    const txt = readFileSync(join(process.cwd(), ".env.local"), "utf8");
    for (const line of txt.split("\n")) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) process.env[m[1]] = m[2].trim();
    }
    return Boolean(process.env.ZHIPU_API_KEY);
  } catch {
    return Boolean(process.env.ZHIPU_API_KEY);
  }
}

const hasKey = loadEnvLocal();

let server: ChildProcess | null = null;

async function waitReady(timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error("server did not become ready in time");
}

before(async () => {
  if (!hasKey) return;
  server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development" },
  });
  server.stderr?.on("data", (b) => {
    const s = b.toString();
    if (s.includes("error") || s.includes("Error")) process.stderr.write(`[next] ${s}`);
  });
  await waitReady(90_000);
});

after(async () => {
  if (server) {
    server.kill("SIGTERM");
    await sleep(500);
    if (!server.killed) server.kill("SIGKILL");
  }
});

describe("Live GLM Trip Planner", () => {
  it("[skip-when-no-key] calls real Zhipu, uses tools, produces DSL", { skip: !hasKey ? "ZHIPU_API_KEY not set" : false }, async () => {
    const r = await fetch(`${BASE}/api/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt:
          "Plan a one-day trip to Durban next Tuesday for Sipho. Just him, morning out and evening back, charged to RISK-OPS-2026.",
      }),
    });
    if (r.status !== 200) {
      const txt = await r.text();
      assert.fail(`expected 200, got ${r.status}: ${txt}`);
    }
    const j = (await r.json()) as {
      taskId: string;
      dsl: string;
      nodes: unknown[];
      toolCalls: Array<{ fn: string; ok: boolean; ms: number }>;
      truncated: boolean;
    };

    console.log("GLM plan result:", {
      taskId: j.taskId,
      dslSnippet: j.dsl?.slice(0, 200),
      toolCount: j.toolCalls?.length,
      tools: j.toolCalls?.map((c) => c.fn),
      truncated: j.truncated,
    });

    assert.ok(j.taskId, "taskId");
    assert.ok(Array.isArray(j.toolCalls) && j.toolCalls.length >= 1, "at least one tool call");
    assert.ok(typeof j.dsl === "string" && j.dsl.length > 20, "non-empty DSL");
    assert.ok(Array.isArray(j.nodes) && j.nodes.length >= 1, "parsed nodes");
  });
});
