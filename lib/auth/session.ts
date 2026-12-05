/**
 * Server-side sessions: a random 256-bit token lives only in an HttpOnly
 * cookie; the store keeps its SHA-256, so a copied data file cannot be
 * replayed as a session.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db } from "../db/store";
import type { User } from "../db/schema";

export const SESSION_COOKIE = "safiri_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Must run inside db.tx so the record is persisted. */
export function createSession(userId: string, now = Date.now()): { token: string; expiresAt: Date } {
  db.state.authSessions = (db.state.authSessions ?? []).filter((session) => Date.parse(session.expiresAt) > now);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now + SESSION_TTL_MS);
  const role = db.state.users.find((user) => user.id === userId)?.role;
  db.state.authSessions.push({
    id: `SES-${randomUUID()}`,
    userId,
    tokenHash: hashToken(token),
    createdAt: new Date(now).toISOString(),
    expiresAt: expiresAt.toISOString(),
    ...(role ? { role } : {}),
  });
  return { token, expiresAt };
}

/** Must run inside db.tx so the removal is persisted. */
export function revokeSession(token: string): void {
  const tokenHash = hashToken(token);
  db.state.authSessions = (db.state.authSessions ?? []).filter((session) => session.tokenHash !== tokenHash);
}

/**
 * Must run inside db.tx. Ends every session of the person: after a password
 * change, deactivation, a new setup link, or "sign out everywhere".
 * Returns how many were ended.
 */
export function revokeUserSessions(userId: string): number {
  const before = (db.state.authSessions ?? []).length;
  db.state.authSessions = (db.state.authSessions ?? []).filter((session) => session.userId !== userId);
  return before - db.state.authSessions.length;
}

export function userForToken(token: string | undefined, now = Date.now()): User | undefined {
  if (!token || token.length > 200) return undefined;
  const tokenHash = hashToken(token);
  const session = (db.state.authSessions ?? []).find((candidate) => candidate.tokenHash === tokenHash);
  if (!session || !(Date.parse(session.expiresAt) > now)) return undefined;
  const user = db.state.users.find((candidate) => candidate.id === session.userId);
  // A deactivated account has no session, even one issued before deactivation.
  if (!user || user.deactivatedAt) return undefined;
  // A role change ends the sessions opened under the old role (sessions from
  // before this check carry no role and run to their expiry).
  if (session.role && session.role !== user.role) return undefined;
  return user;
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export const sessionToken = (req: Request) => readCookie(req, SESSION_COOKIE);

/**
 * Secure in production builds and whenever the public address is https.
 * Behind a TLS-terminating proxy the app itself sees plain http, so the
 * request's own scheme is not consulted: SAFIRI_PUBLIC_URL is the operator's
 * statement of how browsers reach the site. Read raw (not via getPublicUrl)
 * so an invalid value cannot turn sign-in into an error; config validation
 * reports it elsewhere.
 */
export function sessionCookieSecure(): boolean {
  return process.env.NODE_ENV === "production" || /^\s*https:/i.test(process.env.SAFIRI_PUBLIC_URL ?? "");
}

function secureFlag(): string {
  return sessionCookieSecure() ? "; Secure" : "";
}

export function sessionCookie(token: string, expiresAt: Date): string {
  // Rounded up: a few milliseconds of request time must not shorten the
  // cookie by a whole second. The server still enforces expiresAt exactly.
  const maxAge = Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureFlag()}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag()}`;
}

/** The only user shape any auth route returns. */
export function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    department: user.department,
    tier: user.tier,
  };
}
