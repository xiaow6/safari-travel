#!/usr/bin/env node
/**
 * Picks the test files for `npm run test:unit` and `npm run test:demo`, so a
 * new test file is run without editing package.json (that one line used to
 * conflict every time two branches added a test).
 *
 *   unit  – the files listed in UNIT: pure logic, no route handlers.
 *   demo  – every other tests/*.test.ts except the files in LEGACY, which
 *           need a running server and may call the model (see CLAUDE.md).
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const UNIT = ["parser", "contract", "providers", "vat", "store-backends", "policy", "expense-rules"];
const LEGACY = ["pipeline", "ai-additive", "role-smoke"];

const suite = process.argv[2];
if (suite !== "unit" && suite !== "demo") {
  console.error("usage: node scripts/run-tests.mjs unit|demo [node --test options]");
  process.exit(2);
}
const all = readdirSync("tests").filter((name) => name.endsWith(".test.ts")).map((name) => name.slice(0, -".test.ts".length)).sort();
const missing = [...UNIT, ...LEGACY].filter((name) => !all.includes(name));
if (missing.length) {
  console.error(`scripts/run-tests.mjs names test files that do not exist: ${missing.join(", ")}`);
  process.exit(2);
}
const names = suite === "unit" ? UNIT : all.filter((name) => !UNIT.includes(name) && !LEGACY.includes(name));
const args = ["--import", "tsx", "--test", ...(suite === "demo" ? ["--test-timeout=60000"] : []), ...process.argv.slice(3), ...names.map((name) => `tests/${name}.test.ts`)];
// Tests that use real sign-in (SAFIRI_AUTH_MODE=required) keep the fixed
// demo calendar their dates are written for; tests of the calendar choice
// clear this themselves (lib/pipeline/calendar.ts).
const env = { ...process.env, SAFIRI_CALENDAR: process.env.SAFIRI_CALENDAR ?? "demo" };
const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
process.exit(result.status ?? 1);
