import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Browser regression suite for the scripted demo.
 *
 * The web server is a production build started through `scripts/demo.mjs`,
 * which forces SAFIRI_AI_MODE=demo (no model calls). It listens on a fixed
 * port that is NOT the default 3000, and keeps its data in a fresh temporary
 * file, so `.local/safiri-demo.json` is never read or written.
 *
 * Playwright re-evaluates this file in every worker; only the main process
 * starts the web server, so the temporary path is created there and handed to
 * workers through the environment.
 */
const PORT = 3101;
const BASE_URL = `http://127.0.0.1:${PORT}`;

if (!process.env.SAFIRI_E2E_DATA_FILE) {
  const dir = mkdtempSync(join(tmpdir(), "safiri-e2e-"));
  process.env.SAFIRI_E2E_DATA_FILE = join(dir, "safiri-e2e.json");
}

export default defineConfig({
  testDir: "./tests/e2e",
  // All tests share one server process and one data file. Each test creates
  // its own trip, but running serially keeps the timeline simple to debug.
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
    // channel "chromium" runs the full Chromium build in new headless mode,
    // so `npx playwright install chromium --no-shell` is the only download.
    use: { ...devices["Desktop Chrome"], channel: "chromium", viewport: { width: 1440, height: 900 } },
  }],
  webServer: {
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
      SAFIRI_DATA_FILE: process.env.SAFIRI_E2E_DATA_FILE,
      SAFIRI_DEMO_DATE: "2026-09-15",
      NEXT_TELEMETRY_DISABLED: "1",
      // No model credentials, even if the shell or .env.local has one.
      ZHIPU_API_KEY: "",
    },
  },
});
