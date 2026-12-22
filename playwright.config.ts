import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNTS_ENV, SECRETS_ENV } from "./tests/e2e/auth/accounts";
import { prepareRequiredModeData } from "./tests/e2e/auth/prepare";

/**
 * Browser regression suites.
 *
 * Project "chromium" — the scripted demo (SAFIRI_AUTH_MODE=demo). The web
 * server is a production build started through `scripts/demo.mjs`, which
 * forces SAFIRI_AI_MODE=demo (no model calls). It listens on a fixed port that
 * is NOT the default 3000, and keeps its data in a fresh temporary file, so
 * `.local/safiri-demo.json` is never read or written.
 *
 * Project "required-auth" — real sign-in (SAFIRI_AUTH_MODE=required), tests in
 * tests/e2e/auth. A second instance of the same build on port 3111 with its
 * own temporary data file, prepared before the servers start (see
 * tests/e2e/auth/prepare.ts): seeded users get random per-run passwords that
 * exist only in memory and in this process's environment.
 *
 * Playwright re-evaluates this file in every worker; only the main process
 * starts the web servers, so the temporary paths are created there and handed
 * to workers through the environment.
 */
// Fixed ports, never the default 3000. Several worktrees may run this suite at
// the same time; give each its own pair with SAFIRI_E2E_PORT /
// SAFIRI_E2E_AUTH_PORT (the servers refuse to share a port).
const PORT = Number(process.env.SAFIRI_E2E_PORT || 3101);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const AUTH_PORT = Number(process.env.SAFIRI_E2E_AUTH_PORT || 3111);
const AUTH_BASE_URL = `http://127.0.0.1:${AUTH_PORT}`;
const DEMO_DATE = "2026-09-15";

if (!process.env.SAFIRI_E2E_DATA_FILE) {
  const dir = mkdtempSync(join(tmpdir(), "safiri-e2e-"));
  process.env.SAFIRI_E2E_DATA_FILE = join(dir, "safiri-e2e.json");
}
const AUTH_DATA_FILE = prepareRequiredModeData({ SAFIRI_AI_MODE: "demo", SAFIRI_CALENDAR: "demo", SAFIRI_DEMO_DATE: DEMO_DATE, ZHIPU_API_KEY: "" });

// Port 9 (discard) is not served on developer machines or CI runners; a
// connection there is refused locally without any network traffic.
const CLOSED_SMTP_PORT = 9;
export const NOTIFY_ALLOWLIST = (JSON.parse(process.env[ACCOUNTS_ENV]!) as { manager: { email: string } }).manager.email;

const chrome = { ...devices["Desktop Chrome"], channel: "chromium", viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: "./tests/e2e",
  // All tests of a project share one server process and one data file. Each
  // test creates its own trips, but running serially keeps the timeline simple
  // to debug.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Desktop width so the assistant pane and side navigation are visible.
    viewport: { width: 1440, height: 900 },
  },
  projects: [{
    name: "chromium",
    testIgnore: "**/auth/**",
    // channel "chromium" runs the full Chromium build in new headless mode,
    // so `npx playwright install chromium --no-shell` is the only download.
    use: chrome,
  }, {
    name: "required-auth",
    testDir: "./tests/e2e/auth",
    use: {
      ...chrome,
      baseURL: AUTH_BASE_URL,
      // Traces record typed values, including passwords: never keep them here.
      trace: "off",
      // Screenshots only show masked password fields.
      screenshot: "only-on-failure",
    },
  }],
  webServer: [{
    command: "node scripts/demo.mjs",
    url: `${BASE_URL}/api/health`,
    // Never attach to some other process that happens to hold the port.
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PORT: String(PORT),
      SAFIRI_AI_MODE: "demo",
      SAFIRI_AUTH_MODE: "demo",
      SAFIRI_DATA_FILE: process.env.SAFIRI_E2E_DATA_FILE,
      SAFIRI_DEMO_DATE: DEMO_DATE,
      NEXT_TELEMETRY_DISABLED: "1",
      // No model credentials, even if the shell or .env.local has one.
      ZHIPU_API_KEY: "",
      [SECRETS_ENV]: "",
    },
  }, {
    // Same production build as above: Playwright starts web servers one after
    // another, so the build from `scripts/demo.mjs` is complete by now. A
    // second `next build` here would rewrite .next under the running server.
    // With `output: "standalone"` the production server is the standalone
    // server.js (static assets were already copied in by `scripts/demo.mjs`).
    command: "node .next/standalone/server.js",
    url: `${AUTH_BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PORT: String(AUTH_PORT),
      HOSTNAME: "127.0.0.1",
      SAFIRI_AI_MODE: "demo",
      SAFIRI_AUTH_MODE: "required",
      // Fixed dates for repeatable runs; a real pilot uses the real calendar.
      SAFIRI_CALENDAR: "demo",
      SAFIRI_DATA_FILE: AUTH_DATA_FILE,
      SAFIRI_DEMO_DATE: DEMO_DATE,
      NEXT_TELEMETRY_DISABLED: "1",
      ZHIPU_API_KEY: "",
      // The application never needs the test passwords.
      [SECRETS_ENV]: "",
      // Mail goes to a closed local port, so delivery fails at once and never
      // leaves the machine; one attempt per send makes "Failed" immediate.
      // Only the manager is on the allow-list: everyone else's mail is
      // "Not sent". Together they give the Notifications page every state.
      SMTP_URL: `smtp://e2e@127.0.0.1:${CLOSED_SMTP_PORT}`,
      SMTP_TLS: "none",
      SMTP_FROM: "Safiri e2e <noreply@safiri.test>",
      SMTP_PASSWORD: "",
      SAFIRI_NOTIFY_MAX_ATTEMPTS: "1",
      SAFIRI_NOTIFY_ALLOWLIST: NOTIFY_ALLOWLIST,
    },
  }],
});
