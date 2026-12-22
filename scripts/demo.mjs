/**
 * Rehearsal launcher: explicit process env takes precedence over .env.local.
 *
 *   npm run demo       build, then run the standalone production server
 *   npm run dev:demo   next dev
 *
 * Both lock SAFIRI_AI_MODE=demo and listen on 127.0.0.1 (PORT, default 3000).
 * The production server is started exactly as `npm start` starts it
 * (scripts/standalone.mjs: .env loading, data-file path, static assets).
 */
import { fileURLToPath } from "node:url";
import { assertBuilt, copyStaticAssets, createRunner, productionEnv, projectRoot, serverFile, standaloneDir } from "./standalone.mjs";

const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const dev = process.argv.includes("--dev");
const lockedEnv = { SAFIRI_AI_MODE: "demo", SAFIRI_CALENDAR: "demo", NEXT_TELEMETRY_DISABLED: "1" };
const runner = createRunner();

console.log("Safiri scripted demo · local responses · model calls disabled");
try {
  const buildEnv = { ...process.env, ...lockedEnv };
  let code;
  if (dev) {
    code = await runner.run(next, ["dev", "--hostname", "127.0.0.1"], buildEnv, projectRoot);
  } else {
    code = await runner.run(next, ["build"], buildEnv, projectRoot);
    if (code === 0 && !runner.stopping) {
      assertBuilt();
      copyStaticAssets();
      code = await runner.run(serverFile, [], productionEnv({ ...lockedEnv, HOSTNAME: "127.0.0.1" }), standaloneDir);
    }
  }
  process.exitCode = code;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
