/**
 * Accounts of the required-sign-in suite. The Playwright config generates the
 * passwords at random in its main process and keeps them only in the process
 * environment (inherited by test workers); prepare-data.ts stores their
 * hashes in the temporary data file. Nothing here is written to disk.
 */
import { randomBytes } from "node:crypto";

export const ACCOUNT_KEYS = ["employee", "manager", "cfo", "finance", "peer", "admin", "lockout", "assistant", "freshAdmin", "companion"] as const;
export type AccountKey = typeof ACCOUNT_KEYS[number];

export interface Account {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
}
export type AccountMap = Record<AccountKey, Account>;

export const SECRETS_ENV = "SAFIRI_E2E_AUTH_SECRETS";
export const ACCOUNTS_ENV = "SAFIRI_E2E_AUTH_ACCOUNTS";

/** A fresh random password per account (base64url, 32 characters). */
export function generateSecrets(): Record<AccountKey, string> {
  return Object.fromEntries(ACCOUNT_KEYS.map((key) => [key, randomBytes(24).toString("base64url")])) as Record<AccountKey, string>;
}

export function accounts(): AccountMap {
  const raw = process.env[ACCOUNTS_ENV];
  if (!raw) throw new Error(`${ACCOUNTS_ENV} is not set: run through playwright.config.ts.`);
  return JSON.parse(raw) as AccountMap;
}

export function passwordFor(key: AccountKey): string {
  const raw = process.env[SECRETS_ENV];
  if (!raw) throw new Error(`${SECRETS_ENV} is not set: run through playwright.config.ts.`);
  return (JSON.parse(raw) as Record<AccountKey, string>)[key];
}

/** A password that is certainly not the account's (same length and alphabet). */
export function wrongPassword(): string {
  return randomBytes(24).toString("base64url");
}
