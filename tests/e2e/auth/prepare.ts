/**
 * Global preparation for the required-sign-in project, called from
 * playwright.config.ts in the Playwright main process.
 *
 * Why not `globalSetup`: Playwright starts every `webServer` before running
 * globalSetup, but this server must find its users and password hashes in the
 * data file when it starts. So the step runs while the config is evaluated,
 * once, in the main process (workers inherit the environment and skip it).
 *
 * Passwords are generated here at random, kept only in this process's
 * environment (inherited by test workers, explicitly blanked for the web
 * server) and in memory. They are never written to the repository, logs or
 * reports; the data file holds only salted scrypt hashes.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNTS_ENV, SECRETS_ENV, generateSecrets } from "./accounts";

export const AUTH_DATA_ENV = "SAFIRI_E2E_AUTH_DATA_FILE";

export function prepareRequiredModeData(env: Record<string, string>): string {
  const existing = process.env[AUTH_DATA_ENV];
  if (existing && process.env[ACCOUNTS_ENV] && process.env[SECRETS_ENV]) return existing;

  const dir = mkdtempSync(join(tmpdir(), "safiri-e2e-auth-"));
  const file = join(dir, "safiri-e2e-auth.json");
  const secrets = JSON.stringify(generateSecrets());
  const accounts = execFileSync(process.execPath, ["--import", "tsx", "tests/e2e/auth/prepare-data.ts"], {
    encoding: "utf8",
    // stdout carries only ids and emails; stderr goes to the terminal.
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ...env, SAFIRI_DATA_FILE: file, [SECRETS_ENV]: secrets },
  });
  JSON.parse(accounts); // fail early on anything unexpected
  process.env[AUTH_DATA_ENV] = file;
  process.env[SECRETS_ENV] = secrets;
  process.env[ACCOUNTS_ENV] = accounts;
  return file;
}
