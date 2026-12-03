/**
 * UI smoke test — 100 rounds over the rendered HTML.
 *
 * We don't ship a headless-Chrome dep here (saves ~250 MB and weeks of
 * native-build pain). Instead this test:
 *   1. Boots `next dev`
 *   2. Hits the page at `/` repeatedly via plain fetch
 *   3. Asserts the HTML carries the expected nav scaffolding + brand
 *   4. Hits each pattern's API endpoint in parallel with the page render
 *      so we exercise the same flow a clicking user would walk through.
 *
 * Result: every round must satisfy
 *   - GET / returns 200 with "Safiri" in the HTML
 *   - GET /api/health returns ok + chainOk
 *   - POST /api/tasks for the rotating pattern returns a built task
 *   - The /api/parser endpoint round-trips a known DSL string
 *
 * Total: 100 rounds × 4 assertions = 400 checks. Pass/fail is summarised
 * at the end. Exit code is non-zero on any failure.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 3212;
const BASE = `http://localhost:${PORT}`;
const ROUNDS = Number(process.env.SAFIRI_UI_ROUNDS ?? 100);

const PATTERNS = ["01", "02", "03", "04", "05", "06"] as const;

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
  throw new Error("server did not become ready in time");
}

function startServer() {
  server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development" },
  });
  server.stderr?.on("data", (b) => {
    const s = b.toString();
    if (s.includes("error") || s.includes("Error")) process.stderr.write(`[next] ${s}`);
  });
}

async function stopServer() {
  if (server) {
    server.kill("SIGTERM");
    await sleep(500);
    if (!server.killed) server.kill("SIGKILL");
  }
}

interface RoundResult {
  round: number;
  pattern: string;
  ok: boolean;
  errors: string[];
}

async function runOneRound(round: number): Promise<RoundResult> {
  const pattern = PATTERNS[round % PATTERNS.length];
  const errors: string[] = [];

  // 1. Hit the HTML page.
  try {
    const r = await fetch(`${BASE}/`);
    if (r.status !== 200) {
      errors.push(`page status ${r.status}`);
    } else {
      const html = await r.text();
      // The app shell should render the brand and the nav scaffold.
      if (!html.includes("Safiri")) errors.push("page missing 'Safiri'");
      if (!html.includes("Blueprint") && !html.includes("AI Hub")) errors.push("page missing nav");
    }
  } catch (e) {
    errors.push(`page fetch: ${(e as Error).message}`);
  }

  // 2. Health.
  try {
    const r = await fetch(`${BASE}/api/health`);
    const j = await r.json();
    if (!j.ok) errors.push("health not ok");
    if (!j.auditChainOk) errors.push(`audit chain broken at ${j.auditBrokenAtIndex}`);
  } catch (e) {
    errors.push(`health: ${(e as Error).message}`);
  }

  // 3. Run the rotating pattern.
  try {
    const r = await fetch(`${BASE}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pattern, prompt: `ui round ${round}` }),
    });
    if (r.status !== 200) {
      errors.push(`task post ${r.status}`);
    } else {
      const j = await r.json();
      if (!j.taskId) errors.push("task missing id");
      if (!j.steps?.length) errors.push("task missing steps");
    }
  } catch (e) {
    errors.push(`task post: ${(e as Error).message}`);
  }

  // 4. Parser round-trip — proves the AI Output Parser is reachable.
  try {
    const r = await fetch(`${BASE}/api/parser`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `Trip <safiri:link to="/trips/A">A</safiri:link> total <safiri:data path="x" format="zar"/>`,
      }),
    });
    const j = await r.json();
    if (!j.links?.includes("/trips/A")) errors.push("parser link missing");
  } catch (e) {
    errors.push(`parser: ${(e as Error).message}`);
  }

  return { round, pattern, ok: errors.length === 0, errors };
}

async function main() {
  console.log(`UI smoke · ${ROUNDS} rounds against ${BASE}`);
  startServer();
  try {
    await waitReady(60_000);
    const results: RoundResult[] = [];
    const startedAt = Date.now();
    for (let i = 0; i < ROUNDS; i++) {
      const r = await runOneRound(i);
      results.push(r);
      if (!r.ok) {
        console.error(
          `  ✗ round ${i.toString().padStart(3)} · pattern ${r.pattern} · ${r.errors.join(" | ")}`,
        );
      } else if (i === 0 || (i + 1) % 25 === 0 || i === ROUNDS - 1) {
        console.log(`  ✓ round ${i.toString().padStart(3)} · pattern ${r.pattern}`);
      }
    }
    const elapsed = Date.now() - startedAt;
    const failed = results.filter((r) => !r.ok).length;
    const passed = results.length - failed;
    console.log("");
    console.log(`Rounds: ${results.length}  Pass: ${passed}  Fail: ${failed}  Elapsed: ${(elapsed / 1000).toFixed(1)}s`);
    if (failed > 0) {
      console.error("UI smoke: FAILED");
      process.exitCode = 1;
    } else {
      console.log("UI smoke: ✓ all green");
    }
  } finally {
    await stopServer();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
