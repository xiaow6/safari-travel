/**
 * `npm start`: run the standalone production server built by `npm run build`
 * (next.config.ts has output: "standalone", which `next start` does not serve
 * correctly). Static files and public/ are copied next to server.js, the
 * project's .env files are read like `next start` did, and a relative
 * SAFIRI_DATA_FILE is resolved against the project root (scripts/standalone.mjs).
 *
 *   npm start                                   127.0.0.1:3000
 *   npm start -- --port 3100 --hostname 0.0.0.0
 *
 * PORT is honoured. Unlike `next start`, the default address is 127.0.0.1:
 * listening on every interface is an explicit choice (--hostname 0.0.0.0),
 * made together with SAFIRI_AUTH_MODE=required (docs/DEPLOY.zh-CN.md).
 * The ambient HOSTNAME variable (often the machine name) is ignored.
 * SAFIRI_AI_MODE is not changed here; `npm run demo` locks it to demo.
 */
import { assertBuilt, copyStaticAssets, createRunner, productionEnv, serverFile, standaloneDir } from "./standalone.mjs";

const USAGE = "Usage: npm start -- [--port <1-65535>] [--hostname <address>]";

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const key = { "--port": "port", "-p": "port", "--hostname": "hostname", "-H": "hostname" }[flag];
    if (!key) throw new Error(`Unknown argument: ${flag}\n${USAGE}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) throw new Error(`${flag} needs a value.\n${USAGE}`);
    options[key] = value;
    index += 1;
  }
  return options;
}

try {
  const options = parseArgs(process.argv.slice(2));
  const port = options.port ?? process.env.PORT ?? "3000";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error(`Port must be 1-65535.\n${USAGE}`);
  const hostname = options.hostname ?? "127.0.0.1";
  assertBuilt();
  copyStaticAssets();
  const runner = createRunner();
  const env = productionEnv({ NODE_ENV: "production", PORT: port, HOSTNAME: hostname });
  process.exitCode = await runner.run(serverFile, [], env, standaloneDir);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
