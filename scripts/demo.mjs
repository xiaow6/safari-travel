/** Rehearsal launcher: explicit process env takes precedence over .env.local. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const env = { ...process.env, SAFIRI_AI_MODE: "demo", NEXT_TELEMETRY_DISABLED: "1" };
let child;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    if (child) child.kill(signal);
  });
}

function run(args) {
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, [next, ...args], { cwd, env, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      child = undefined;
      if (stopping) resolve(130);
      else if (signal) reject(new Error(`Demo process stopped (${signal}).`));
      else resolve(code ?? 1);
    });
  });
}

console.log("Safiri scripted demo · local responses · model calls disabled");
try {
  const dev = process.argv.includes("--dev");
  let code = dev ? 0 : await run(["build"]);
  if (code === 0 && !stopping) code = await run([dev ? "dev" : "start", "--hostname", "127.0.0.1"]);
  process.exitCode = code;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
