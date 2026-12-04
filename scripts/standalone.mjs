/**
 * Shared by `npm start` (scripts/start.mjs) and `npm run demo`
 * (scripts/demo.mjs): run the `output: "standalone"` production server.
 *
 * .next/standalone/server.js changes its working directory to
 * .next/standalone and only reads .env files there, and serves .next/static
 * and public/ only from inside that folder. So the launcher (1) loads the
 * project's .env files itself, with the same loader and precedence as
 * `next start`, (2) resolves a relative SAFIRI_DATA_FILE (and the default
 * .local/safiri-demo.json) and the receipt-document directory (default
 * .local/receipt-files) against the project root, and (3) copies
 * .next/static and public/ next to server.js.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("../", import.meta.url));
export const standaloneDir = join(projectRoot, ".next", "standalone");
export const serverFile = join(standaloneDir, "server.js");

/**
 * Environment for server.js, matching what `next start` saw: variables
 * already set in the process win over .env.production.local, .env.local,
 * .env.production, .env. `overrides` win over everything.
 */
export function productionEnv(overrides = {}) {
  const { loadEnvConfig } = createRequire(import.meta.url)("@next/env");
  const { combinedEnv } = loadEnvConfig(projectRoot, false, { info() {}, error: console.error });
  const env = { ...combinedEnv, ...overrides };
  const dataFile = env.SAFIRI_DATA_FILE?.trim();
  // Postgres (DATABASE_URL) and the JSON file are exclusive; the server refuses both.
  if (!dataFile) {
    // Unset or blank: the default file, unless Postgres is configured.
    if (env.DATABASE_URL?.trim()) env.SAFIRI_DATA_FILE = "";
    else env.SAFIRI_DATA_FILE = join(projectRoot, ".local", "safiri-demo.json");
  } else if (dataFile !== ":memory:" && !isAbsolute(dataFile)) env.SAFIRI_DATA_FILE = resolve(projectRoot, dataFile);
  // Receipt documents (lib/expenses/storage.ts) default to <cwd>/.local/receipt-files;
  // server.js runs inside .next/standalone, which the next build replaces, so
  // pin the directory to the project root as well. ":memory:" keeps them in memory.
  const receiptDir = env.SAFIRI_RECEIPT_FILE_DIR?.trim();
  if (receiptDir) env.SAFIRI_RECEIPT_FILE_DIR = isAbsolute(receiptDir) ? receiptDir : resolve(projectRoot, receiptDir);
  else if (env.SAFIRI_DATA_FILE?.trim() !== ":memory:") env.SAFIRI_RECEIPT_FILE_DIR = join(projectRoot, ".local", "receipt-files");
  return env;
}

/** Copy the build's static files and public/ to where server.js serves them from. */
export function copyStaticAssets() {
  const targetStatic = join(standaloneDir, ".next", "static");
  rmSync(targetStatic, { recursive: true, force: true });
  cpSync(join(projectRoot, ".next", "static"), targetStatic, { recursive: true });
  const targetPublic = join(standaloneDir, "public");
  rmSync(targetPublic, { recursive: true, force: true });
  if (existsSync(join(projectRoot, "public"))) cpSync(join(projectRoot, "public"), targetPublic, { recursive: true });
}

export function assertBuilt() {
  if (!existsSync(serverFile)) {
    throw new Error("Missing .next/standalone/server.js. Run \"npm run build\" first (next.config.ts must keep output: \"standalone\").");
  }
  if (!existsSync(join(projectRoot, ".next", "static"))) throw new Error("Missing .next/static. Run \"npm run build\" first.");
}

/** Runs node scripts one at a time and forwards SIGINT/SIGTERM to the current one. */
export function createRunner() {
  let child;
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stopping = true;
      if (child) child.kill(signal);
    });
  }
  return {
    get stopping() { return stopping; },
    run(command, args, env, cwd = projectRoot) {
      return new Promise((resolvePromise, reject) => {
        child = spawn(process.execPath, [command, ...args], { cwd, env, stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          child = undefined;
          if (stopping) resolvePromise(130);
          else if (signal) reject(new Error(`Process stopped (${signal}).`));
          else resolvePromise(code ?? 1);
        });
      });
    },
  };
}
