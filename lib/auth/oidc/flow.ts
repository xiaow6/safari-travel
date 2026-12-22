/**
 * Single sign-on flow (OpenID Connect authorisation code + PKCE).
 *
 *   GET /api/auth/oidc/start[?next=/path][&email=hint]
 *       → 303 to the provider. A random state, nonce and PKCE verifier are
 *         kept on the server for 10 minutes; the state is also set in an
 *         HttpOnly cookie, so the callback must come back to the browser that
 *         started it (no login CSRF).
 *   GET /api/auth/oidc/callback?code&state
 *       → exchanges the code, verifies the ID token (./provider.ts), takes the
 *         e-mail only when the provider vouches for it (./claims below), in an
 *         allowed domain, and signs in the EXISTING active person with that
 *         e-mail. No account is ever created here. → 303 to `next` with the
 *         session cookie, or 303 to /?signin_error=<code> (SIGN_IN_ERRORS).
 *
 * Audited: auth:login { method: "oidc", issuer } for a signed-in person,
 * auth:oidc:refused { reason, issuer } when the e-mail matched a person who
 * may not sign in (deactivated). Refusals for unknown e-mails are not audited
 * (no organisation to file them under) and are told apart only by the code.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendAudit, db } from "../../db/store";
import type { User } from "../../db/schema";
import { createSession, readCookie, sessionCookie, sessionCookieSecure } from "../session";
import { getAuthMode } from "../../server/config";
import { ssoStatus, type OidcConfig } from "./config";
import { authorizationUrl, exchangeCode, OidcError, verifyIdToken } from "./provider";

export const STATE_COOKIE = "safiri_oidc";
const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 2000;

/** Codes in ?signin_error=, with the words the sign-in page shows. */
export const SIGN_IN_ERRORS: Record<string, string> = {
  sso_off: "Single sign-on is not set up for Safiri yet. Sign in with your password.",
  expired: "The sign-in took too long or was started in another browser. Please try again.",
  cancelled: "The sign-in was cancelled.",
  provider_unavailable: "The sign-in provider could not be reached. Please try again in a few minutes.",
  provider_misconfigured: "Single sign-on is not set up correctly. Tell your Safiri administrator.",
  provider_refused: "The sign-in provider did not accept the sign-in. Please try again.",
  invalid_token: "The sign-in could not be verified. Please try again.",
  email_not_verified: "Your provider did not confirm your e-mail address, so Safiri cannot match it to an account.",
  domain_not_allowed: "That e-mail address is not one of your organisation's addresses for Safiri.",
  no_account: "There is no active Safiri account for that e-mail address. Ask your administrator to add you.",
};

interface Pending { nonce: string; verifier: string; next: string; at: number }
const pending = new Map<string, Pending>();

function prune(now: number) {
  for (const [state, entry] of pending) if (now - entry.at > PENDING_TTL_MS) pending.delete(state);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

/** Only a path on this site: "/x", never "//host" or a full URL. */
export function safeNext(value: string | null | undefined): string {
  if (!value || typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || value.length > 500 || /[\u0000-\u001f]/.test(value)) return "/";
  return value;
}

const stateCookie = (value: string, maxAge: number) => `${STATE_COOKIE}=${value}; Path=/api/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${sessionCookieSecure() ? "; Secure" : ""}`;
const redirect = (location: string, cookies: string[] = []) => {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
};
const failed = (code: string) => redirect(`/?signin_error=${encodeURIComponent(code)}`, [stateCookie("", 0)]);

/** The e-mail the provider vouches for, or why there is none. */
export function verifiedEmail(config: OidcConfig, claims: Record<string, unknown>): { email: string } | { error: "email_not_verified" | "domain_not_allowed" } {
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const flag = (value: unknown) => value === true || value === "true";
  // Google sets email_verified. Microsoft Entra does not; its optional claim
  // xms_edov (e-mail domain owner verified) must be configured for the app.
  const verified = config.provider === "microsoft" ? flag(claims.xms_edov) || flag(claims.email_verified) : flag(claims.email_verified);
  if (!email || !/^[^@\s]+@[^@\s]+$/.test(email) || !verified) return { error: "email_not_verified" };
  const domain = email.split("@")[1];
  if (!config.allowedDomains.includes(domain)) return { error: "domain_not_allowed" };
  // Google Workspace: the hosted domain, when present, must be allowed too.
  if (config.provider === "google" && typeof claims.hd === "string" && !config.allowedDomains.includes(claims.hd.toLowerCase())) return { error: "domain_not_allowed" };
  return { email };
}

export async function handleStart(req: Request): Promise<Response> {
  if (getAuthMode() !== "required") return failed("sso_off");
  const status = ssoStatus();
  if (!status.enabled) return failed("sso_off");
  const url = new URL(req.url);
  const now = Date.now();
  prune(now);
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const hint = url.searchParams.get("email")?.trim().slice(0, 320);
  let location: string;
  try {
    location = await authorizationUrl(status.config, { state, nonce, challenge, ...(hint && /^[^@\s]+@[^@\s]+$/.test(hint) ? { loginHint: hint } : {}) });
  } catch (error) {
    return failed(error instanceof OidcError ? error.code : "provider_unavailable");
  }
  pending.set(state, { nonce, verifier, next: safeNext(url.searchParams.get("next")), at: now });
  return redirect(location, [stateCookie(state, PENDING_TTL_MS / 1000)]);
}

export async function handleCallback(req: Request): Promise<Response> {
  if (getAuthMode() !== "required") return failed("sso_off");
  const status = ssoStatus();
  if (!status.enabled) return failed("sso_off");
  const config = status.config;
  const url = new URL(req.url);
  const state = url.searchParams.get("state") ?? "";
  const cookieState = readCookie(req, STATE_COOKIE) ?? "";
  const entry = state ? pending.get(state) : undefined;
  if (state) pending.delete(state); // one use only
  if (url.searchParams.get("error")) return failed(url.searchParams.get("error") === "access_denied" ? "cancelled" : "provider_refused");
  if (!entry || !cookieState || cookieState !== state || Date.now() - entry.at > PENDING_TTL_MS) return failed("expired");
  const code = url.searchParams.get("code");
  if (!code || code.length > 4096) return failed("provider_refused");

  let claims: Record<string, unknown>;
  try {
    const idToken = await exchangeCode(config, code, entry.verifier);
    claims = await verifyIdToken(config, idToken, entry.nonce);
  } catch (error) {
    return failed(error instanceof OidcError ? error.code : "provider_unavailable");
  }
  const email = verifiedEmail(config, claims);
  if ("error" in email) return failed(email.error);
  const user: User | undefined = db.state.users.find((candidate) => candidate.email.toLowerCase() === email.email);
  if (!user) return failed("no_account");
  if (user.deactivatedAt) {
    await db.tx(() => appendAudit({ orgId: user.orgId, actorId: user.id, actorKind: "human", action: "auth:oidc:refused", subjectKind: "user", subjectId: user.id, payload: { reason: "deactivated", issuer: config.issuer } }));
    return failed("no_account");
  }
  const session = await db.tx(() => {
    const created = createSession(user.id);
    appendAudit({ orgId: user.orgId, actorId: user.id, actorKind: "human", action: "auth:login", subjectKind: "user", subjectId: user.id, payload: { method: "oidc", issuer: config.issuer } });
    return created;
  });
  return redirect(entry.next, [sessionCookie(session.token, session.expiresAt), stateCookie("", 0)]);
}

/** Tests: forget pending sign-ins. */
export function resetPendingSignIns() { pending.clear(); }
