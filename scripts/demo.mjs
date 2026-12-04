/**
 * Rehearsal launcher: explicit process env takes precedence over .env.local.
 *
 *   npm run demo       build, then run the standalone production server
 *   npm run dev:demo   next dev
 *
 * Both lock SAFIRI_AI_MODE=demo and listen on 127.0.0.1 (PORT, default 3000).
 *
 * With `output: "standalone"` the production server is
 * .next/standalone/server.js, not `next start`. That server changes its
 * working directory to .next/standalone and only reads .env files there, so
 * this launcher (1) loads the project's .env files itself, exactly as
 * `next start` did, (2) resolves a relative SAFIRI_DATA_FILE (and the default
 * .local/safiri-demo.json) against the project root, and (3) copies
 * .next/static and public/ next to server.js so fonts and assets are served.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const standalone = join(cwd, ".next", "standalone");
const dev = process.argv.includes("--dev");

let child;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    if (child) child.kill(signal);
  });
}

function run(command, args, env, runCwd = cwd) {
  return new Promise((resolvePromise, reject) => {
    child = spawn(process.execPath, [command, ...args], { cwd: runCwd, env, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      child = undefined;
      if (stopping) resolvePromise(130);
      else if (signal) reject(new Error(`Demo process stopped (${signal}).`));
      else resolvePromise(code ?? 1);
    });
  });
}

/** Environment for the standalone server, matching what `next start` saw. */
function productionEnv() {
  // Same loader and precedence as `next start`: variables already set in the
  // process win over .env.production.local, .env.local, .env.production, .env.
  const { loadEnvConfig } = createRequire(import.meta.url)("@next/env");
  const { combinedEnv } = loadEnvConfig(cwd, false, { info() {}, error: console.error });
  const env = { ...combinedEnv, ...lockedEnv(), HOSTNAME: "127.0.0.1" };
  const dataFile = env.SAFIRI_DATA_FILE?.trim();
  if (!dataFile) env.SAFIRI_DATA_FILE = join(cwd, ".local", "safiri-demo.json");
  else if (dataFile !== ":memory:" && !isAbsolute(dataFile)) env.SAFIRI_DATA_FILE = resolve(cwd, dataFile);
  return env;
}

function lockedEnv() {
  return { SAFIRI_AI_MODE: "demo", NEXT_TELEMETRY_DISABLED: "1" };
}

/** server.js serves .next/static and public/ only from inside the standalone folder. */
function copyStaticAssets() {
  const targetStatic = join(standalone, ".next", "static");
  rmSync(targetStatic, { recursive: true, force: true });
  cpSync(join(cwd, ".next", "static"), targetStatic, { recursive: true });
  const targetPublic = join(standalone, "public");
  rmSync(targetPublic, { recursive: true, force: true });
  if (existsSync(join(cwd, "public"))) cpSync(join(cwd, "public"), targetPublic, { recursive: true });
}

console.log("Safiri scripted demo · local responses · model calls disabled");
try {
  const buildEnv = { ...process.env, ...lockedEnv() };
  let code;
  if (dev) {
    code = await run(next, ["dev", "--hostname", "127.0.0.1"], buildEnv);
  } else {
    code = await run(next, ["build"], buildEnv);
    if (code === 0 && !stopping) {
      if (!existsSync(join(standalone, "server.js"))) {
        throw new Error("Missing .next/standalone/server.js; next.config.ts must keep output: \"standalone\".");
      }
      copyStaticAssets();
      code = await run(join(standalone, "server.js"), [], productionEnv(), standalone);
    }
  }
  process.exitCode = code;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
