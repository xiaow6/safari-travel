/**
 * Password sign-in per organisation (round 11, X3). Password sign-in stays
 * available so the first administrator can set things up; an administrator
 * can then restrict it:
 *   "allowed"         everyone with a password (default)
 *   "administrators"  only administrators (a way in if the provider is down)
 *   "off"             nobody: single sign-on only
 * The last two can only be chosen while single sign-on is configured.
 * The login route calls passwordSignInAllowed after the password checks out,
 * so the answer never reveals anything about an account to someone without
 * its password.
 */
import type { Organization, User } from "../../db/schema";
import { appendAudit, db } from "../../db/store";
import { ssoPublicView, ssoStatus } from "./config";

export type PasswordSignIn = NonNullable<Organization["passwordSignIn"]>;
const MODES: PasswordSignIn[] = ["allowed", "administrators", "off"];

export const passwordSignInFor = (orgId: string): PasswordSignIn => db.state.organizations.find((org) => org.id === orgId)?.passwordSignIn ?? "allowed";

export function passwordSignInAllowed(user: User): boolean {
  const mode = passwordSignInFor(user.orgId);
  // Without a working provider a restriction would lock everyone out: it does not apply.
  if (mode === "allowed" || !ssoStatus().enabled) return true;
  return mode === "administrators" && user.role === "admin";
}

export const PASSWORD_OFF_MESSAGE = "Your organisation signs in to Safiri with single sign-on. Use the single sign-on button.";

export function signInSettingsView(orgId: string) {
  const org = db.state.organizations.find((candidate) => candidate.id === orgId);
  return {
    sso: ssoPublicView(),
    passwordSignIn: passwordSignInFor(orgId),
    updatedAt: org?.passwordSignInUpdatedAt ?? null,
    updatedBy: org?.passwordSignInUpdatedBy ?? null,
  };
}

export class SignInSettingsError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly field?: string, readonly extra?: Record<string, unknown>) { super(message); }
}

/** PATCH { passwordSignIn, updatedAt? }. Must run inside db.tx. */
export function updateSignInSettings(admin: User, body: Record<string, unknown>) {
  const extra = Object.keys(body).find((key) => key !== "passwordSignIn" && key !== "updatedAt");
  if (extra) throw new SignInSettingsError(`Unknown setting "${extra}".`, 400, undefined, extra);
  const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId)!;
  const current = signInSettingsView(admin.orgId);
  if (body.updatedAt !== undefined && body.updatedAt !== current.updatedAt) throw new SignInSettingsError("Someone else changed the sign-in settings; reload and try again.", 409, "settings_changed", undefined, { current });
  const mode = body.passwordSignIn;
  if (typeof mode !== "string" || !MODES.includes(mode as PasswordSignIn)) throw new SignInSettingsError('passwordSignIn must be "allowed", "administrators" or "off".', 400, undefined, "passwordSignIn");
  if (mode !== "allowed" && !ssoStatus().enabled) throw new SignInSettingsError("Set up single sign-on before restricting password sign-in, or nobody could sign in.", 409, "sso_not_configured", "passwordSignIn");
  const changed = mode !== current.passwordSignIn;
  if (changed) {
    if (mode === "allowed") delete org.passwordSignIn; else org.passwordSignIn = mode as PasswordSignIn;
    org.passwordSignInUpdatedAt = new Date().toISOString();
    org.passwordSignInUpdatedBy = admin.id;
    appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:sign-in:update", subjectKind: "policy", subjectId: admin.orgId, payload: { passwordSignIn: mode, from: current.passwordSignIn } });
  }
  return { settings: signInSettingsView(admin.orgId), changed: changed ? ["passwordSignIn"] : [] };
}
