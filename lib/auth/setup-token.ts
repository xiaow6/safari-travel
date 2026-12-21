/**
 * One-time password-setup links. A random 256-bit token is returned once to
 * the administrator; the store keeps only its SHA-256. A link works once,
 * expires, and is replaced by any newer link for the same person.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db } from "../db/store";
import type { PasswordSetupToken, User } from "../db/schema";
import { revokeUserSessions } from "./session";

export const SETUP_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;
export const MAX_SETUP_TOKEN_LENGTH = 200;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const tokens = () => (db.state.passwordSetupTokens ??= []);

/**
 * Must run inside db.tx. Revokes the person's earlier unused links and ends
 * all their sessions: a new link means the account is being reset.
 */
export function issueSetupToken(user: User, createdBy: string, now = Date.now()): { token: string; record: PasswordSetupToken } {
  revokeSetupTokens(user.id, now);
  revokeUserSessions(user.id);
  // Records long past expiry can never be used again; keep the table small.
  db.state.passwordSetupTokens = tokens().filter((record) => Date.parse(record.expiresAt) > now - SETUP_TOKEN_TTL_MS);
  const token = randomBytes(32).toString("base64url");
  const record: PasswordSetupToken = {
    id: `PST-${randomUUID()}`,
    orgId: user.orgId,
    userId: user.id,
    tokenHash: hashToken(token),
    createdBy,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SETUP_TOKEN_TTL_MS).toISOString(),
  };
  tokens().push(record);
  return { token, record };
}

/** Must run inside db.tx. */
export function revokeSetupTokens(userId: string, now = Date.now()): void {
  for (const record of tokens()) {
    if (record.userId === userId && !record.usedAt && !record.revokedAt) record.revokedAt = new Date(now).toISOString();
  }
}

/** The usable record for a token, or undefined when unknown, used, replaced or expired. */
export function usableSetupToken(token: unknown, now = Date.now()): PasswordSetupToken | undefined {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_SETUP_TOKEN_LENGTH) return undefined;
  const tokenHash = hashToken(token);
  const record = tokens().find((candidate) => candidate.tokenHash === tokenHash);
  if (!record || record.usedAt || record.revokedAt || !(Date.parse(record.expiresAt) > now)) return undefined;
  return record;
}

export function hasPendingSetupToken(userId: string, now = Date.now()): boolean {
  return tokens().some((record) => record.userId === userId && !record.usedAt && !record.revokedAt && Date.parse(record.expiresAt) > now);
}
