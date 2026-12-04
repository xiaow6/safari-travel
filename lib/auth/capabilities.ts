/**
 * What the signed-in person may do, for the UI to show or hide controls.
 * The server still checks every request; this only predicts its answers.
 */
import { db } from "../db/store";
import type { User } from "../db/schema";
import { SCENARIOS } from "../pipeline/scenarios";
import { consentCurrent, profileGaps } from "../profile";
import { holdsGrantFrom } from "./access";
import { sanitiseTripSeed } from "./trip-seed";

/** People this user may book and claim for: valid on-behalf grants from active colleagues. */
export function actsFor(user: User) {
  return (user.onBehalfGrants ?? [])
    .filter((grant) => grant.granteeId === user.id && holdsGrantFrom(user, grant.grantorId))
    .map((grant) => {
      const grantor = db.state.users.find((candidate) => candidate.id === grant.grantorId)!;
      return { userId: grantor.id, firstName: grantor.firstName, lastName: grantor.lastName, validUntil: grant.validUntil };
    });
}

/**
 * Each Hub scenario and whether POST /api/trips/start would accept it for
 * this person, by running the same seed checks the route runs (no write).
 */
export async function scenarioStarts(user: User, required: boolean) {
  return Promise.all(SCENARIOS.map(async (scenario) => {
    if (!required) return { id: scenario.id, allowed: true as const };
    const result = sanitiseTripSeed(user, scenario.pipeline, structuredClone(scenario.seedTrip ?? {}));
    if (!(result instanceof Response)) return { id: scenario.id, allowed: true as const };
    const body = await result.json().catch(() => ({})) as { error?: string };
    return { id: scenario.id, allowed: false as const, status: result.status, reason: body.error ?? "Not available." };
  }));
}

export function profileStatus(user: User) {
  const missing = profileGaps(user);
  return { complete: missing.length === 0, missing, consentCurrent: consentCurrent(user.profile) };
}
