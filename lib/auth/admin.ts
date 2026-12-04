/**
 * Shared checks for /api/admin/* routes: administrator sessions only, never
 * in demonstration sign-in mode, always scoped to the administrator's own
 * organisation, with strict input validation.
 */
import { appendAudit, db } from "../db/store";
import type { AuditLogEntry, Role, Tier, User } from "../db/schema";
import { getAuthMode } from "../server/config";
import { forbidden, requireActor } from "./access";
import { hasPendingSetupToken } from "./setup-token";

export const ROLES: readonly Role[] = ["employee", "manager", "director", "executive", "travel_manager", "finance", "admin"];

const NO_STORE = { "Cache-Control": "no-store" };

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const badRequest = (error: string, field?: string) => json({ error, ...(field ? { field } : {}) }, 400);
/**
 * Email addresses are unique across every organisation (sign-in is by email),
 * so a taken address must not reveal whether it belongs to this organisation
 * or another one: every "email_taken" answer uses the same neutral wording.
 */
export const EMAIL_UNAVAILABLE = "This email address can't be used for a new account. Use a different address.";
export const emailUnavailable = () => json({ error: EMAIL_UNAVAILABLE, code: "email_taken" }, 409);
export const conflict = (error: string, code: string) =>
  code === "email_taken" ? emailUnavailable() : json({ error, code }, 409);
export const userNotFound = () => json({ error: "user not found" }, 404);

/** The administrator for this request, or the Response to send back. */
export function requireAdmin(req: Request): User | Response {
  if (getAuthMode() !== "required") return forbidden("Administration requires SAFIRI_AUTH_MODE=required.");
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  if (!ctx.required) return forbidden("Administration requires SAFIRI_AUTH_MODE=required.");
  if (ctx.user.role !== "admin") return forbidden("Administrator access required.");
  return ctx.user;
}

/** A JSON object body, or a 400 Response. */
export async function readObject(req: Request): Promise<Record<string, unknown> | Response> {
  const text = await req.text().catch(() => "");
  if (text.length > 64 * 1024) return badRequest("Request body is too large.");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    return badRequest("Request body must be JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest("Request body must be a JSON object.");
  return body as Record<string, unknown>;
}

export function unknownKey(body: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(body).find((key) => !allowed.includes(key));
}

/** A same-organisation person, never one from another tenant. */
export function findOrgUser(orgId: string, userId: string): User | undefined {
  return db.state.users.find((user) => user.id === userId && user.orgId === orgId);
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Check<T> = { value: T } | { error: string };

export function checkText(value: unknown, field: string, max = 100): Check<string> {
  if (typeof value !== "string") return { error: `${field} must be a string.` };
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) return { error: `${field} must be 1–${max} printable characters.` };
  return { value: trimmed };
}

export function checkEmail(value: unknown): Check<string> {
  if (typeof value !== "string") return { error: "email must be a string." };
  const email = value.trim().toLowerCase();
  if (email.length > 320 || !EMAIL.test(email) || CONTROL.test(email)) return { error: "email is not a valid address." };
  return { value: email };
}

export function checkRole(value: unknown): Check<Role> {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value)
    ? { value: value as Role }
    : { error: `role must be one of: ${ROLES.join(", ")}.` };
}

export function checkTier(value: unknown): Check<Tier> {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 5
    ? { value: value as Tier }
    : { error: "tier must be an integer from 1 to 5." };
}

export function checkCostCentre(orgId: string, value: unknown): Check<string> {
  if (typeof value !== "string") return { error: "costCentreId must be a string." };
  return db.state.costCentres.some((centre) => centre.id === value && centre.orgId === orgId)
    ? { value }
    : { error: "costCentreId is not a cost centre of this organisation." };
}

/** null clears the manager; otherwise an active same-organisation person, without a reporting loop. */
export function checkManager(orgId: string, subjectId: string | null, value: unknown): Check<string | null> {
  if (value === null) return { value: null };
  if (typeof value !== "string") return { error: "managerId must be a user id or null." };
  if (value === subjectId) return { error: "managerId cannot be the user themself." };
  const manager = findOrgUser(orgId, value);
  if (!manager) return { error: "managerId is not a user of this organisation." };
  if (manager.deactivatedAt) return { error: "managerId refers to a deactivated user." };
  if (subjectId) {
    const seen = new Set<string>();
    for (let cursor: User | undefined = manager; cursor?.managerId; cursor = findOrgUser(orgId, cursor.managerId)) {
      if (cursor.managerId === subjectId) return { error: "managerId would create a reporting loop." };
      if (seen.has(cursor.id)) break;
      seen.add(cursor.id);
    }
  }
  return { value };
}

export const activeAdminCount = (orgId: string) =>
  db.state.users.filter((user) => user.orgId === orgId && user.role === "admin" && !user.deactivatedAt).length;

/** True when taking this person out of the active-admin set leaves the organisation with none. */
export function wouldRemoveLastAdmin(user: User): boolean {
  return user.role === "admin" && !user.deactivatedAt && activeAdminCount(user.orgId) <= 1;
}

/** The only user shape admin routes return: no credential material. */
export function adminUserView(user: User) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    tier: user.tier,
    department: user.department,
    costCentreId: user.costCentreId,
    managerId: user.managerId ?? null,
    status: user.deactivatedAt ? "deactivated" as const : "active" as const,
    deactivatedAt: user.deactivatedAt ?? null,
    hasPassword: (db.state.credentials ?? []).some((credential) => credential.userId === user.id),
    pendingInvite: hasPendingSetupToken(user.id),
  };
}

/** Admin audit entry. Payloads carry field names and values, never secrets. Call inside db.tx. */
export function auditAdmin(admin: User, action: string, subjectKind: AuditLogEntry["subjectKind"], subjectId: string, payload: Record<string, unknown>) {
  appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action, subjectKind, subjectId, payload });
}
