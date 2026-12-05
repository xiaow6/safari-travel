/**
 * Per-user interface preferences: small, non-sensitive, strictly validated.
 * Today only the first sign-in checklist, per role:
 *
 *   { firstRun: { <role>: { dismissed: boolean, opened: string[] } } }
 *
 * A PUT merges per role: a role named in the body replaces that role's
 * fields given (dismissed and/or opened); other roles are kept. A role set to
 * null is cleared. Step ids: lower-case letters, digits and hyphens, at most
 * 32 characters, at most 20 per role, no repeats. Unknown keys are refused.
 * Not audited (no business or personal data), not encrypted.
 */
import type { Role, User, UserPreferences } from "../db/schema";
import { ProfileError } from "./index";

export const PREFERENCES_MAX_BYTES = 4096;
const ROLES: readonly Role[] = ["employee", "manager", "director", "executive", "travel_manager", "finance", "admin"];
const STEP_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_STEPS = 20;

const bad = (field: string, message: string) => new ProfileError(message, 400, "invalid_preferences", field);
const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

type FirstRunPatch = Partial<Record<Role, { dismissed?: boolean; opened?: string[] } | null>>;
export interface PreferencesPatch { firstRun?: FirstRunPatch }

export function parsePreferencesPatch(body: Record<string, unknown>): PreferencesPatch {
  const unknown = Object.keys(body).filter((key) => key !== "firstRun");
  if (unknown.length) throw bad(unknown[0], `Unknown preference: ${unknown[0]}.`);
  const patch: PreferencesPatch = {};
  if (body.firstRun === undefined) return patch;
  if (!isObject(body.firstRun)) throw bad("firstRun", "firstRun must be an object keyed by role.");
  const firstRun: FirstRunPatch = {};
  for (const [role, value] of Object.entries(body.firstRun)) {
    if (!(ROLES as readonly string[]).includes(role)) throw bad(`firstRun.${role}`, `Unknown role: ${role}.`);
    if (value === null) { firstRun[role as Role] = null; continue; }
    if (!isObject(value)) throw bad(`firstRun.${role}`, "Each role's checklist must be an object.");
    const extra = Object.keys(value).filter((key) => key !== "dismissed" && key !== "opened");
    if (extra.length) throw bad(`firstRun.${role}.${extra[0]}`, `Unknown checklist field: ${extra[0]}.`);
    const entry: { dismissed?: boolean; opened?: string[] } = {};
    if (value.dismissed !== undefined) {
      if (typeof value.dismissed !== "boolean") throw bad(`firstRun.${role}.dismissed`, "dismissed must be true or false.");
      entry.dismissed = value.dismissed;
    }
    if (value.opened !== undefined) {
      const opened = value.opened;
      if (!Array.isArray(opened) || opened.length > MAX_STEPS) throw bad(`firstRun.${role}.opened`, `opened must be a list of at most ${MAX_STEPS} step ids.`);
      if (!opened.every((id) => typeof id === "string" && STEP_ID.test(id))) throw bad(`firstRun.${role}.opened`, "Step ids are lower-case letters, digits and hyphens, at most 32 characters.");
      if (new Set(opened).size !== opened.length) throw bad(`firstRun.${role}.opened`, "Step ids must not repeat.");
      entry.opened = [...opened] as string[];
    }
    if (!Object.keys(entry).length) throw bad(`firstRun.${role}`, "Give dismissed and/or opened, or null to clear.");
    firstRun[role as Role] = entry;
  }
  patch.firstRun = firstRun;
  return patch;
}

/** Applies a parsed patch to the user (call inside db.tx). */
export function applyPreferencesPatch(user: User, patch: PreferencesPatch): UserPreferences {
  const now = new Date().toISOString();
  const preferences: UserPreferences = structuredClone(user.preferences ?? {});
  if (patch.firstRun) {
    const firstRun = preferences.firstRun ?? {};
    for (const [role, entry] of Object.entries(patch.firstRun) as Array<[Role, FirstRunPatch[Role]]>) {
      if (entry === null || entry === undefined) { delete firstRun[role]; continue; }
      const current = firstRun[role] ?? { dismissed: false, opened: [] };
      firstRun[role] = { dismissed: entry.dismissed ?? current.dismissed, opened: entry.opened ?? current.opened, updatedAt: now };
    }
    preferences.firstRun = firstRun;
  }
  user.preferences = preferences;
  return preferencesView(user);
}

/** What GET returns: every role's checklist state, and the person's current role. */
export function preferencesView(user: User): UserPreferences & { role: Role } {
  return { role: user.role, firstRun: structuredClone(user.preferences?.firstRun ?? {}) };
}
