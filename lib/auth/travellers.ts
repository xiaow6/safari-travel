/**
 * Route-level guard for traveller lists the pipeline runner fills in by
 * itself (a party size read from the prompt or a clarification reply picks
 * colleagues from the owner's department). The runner does not check whether
 * those colleagues are deactivated or in the same organisation, and being a
 * traveller grants the itinerary view, so in required mode every trip a route
 * returns after such a step passes through here (inside the same db.tx).
 */
import { appendAudit, db } from "../db/store";
import type { Trip, User } from "../db/schema";

const usable = (user: User | undefined, orgId: string): user is User => !!user && user.orgId === orgId && !user.deactivatedAt;

/** Replace unusable travellers with active colleagues, keeping the party size where possible. */
export function repairTravellers(trip: Trip): { removed: string[]; added: string[] } {
  const seen = new Set<string>();
  const keep: string[] = [];
  const removed: string[] = [];
  for (const id of trip.travellerIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (usable(db.state.users.find((user) => user.id === id), trip.orgId)) keep.push(id);
    else removed.push(id);
  }
  if (removed.length === 0) {
    if (keep.length !== trip.travellerIds.length) trip.travellerIds = keep; // duplicates only
    return { removed, added: [] };
  }
  const owner = db.state.users.find((user) => user.id === trip.ownerId && user.orgId === trip.orgId);
  const added = db.state.users
    .filter((user) => usable(user, trip.orgId) && user.department === owner?.department && !keep.includes(user.id))
    .slice(0, removed.length)
    .map((user) => user.id);
  trip.travellerIds = [...keep, ...added];
  if (removed.length) {
    appendAudit({
      orgId: trip.orgId,
      actorId: "SYSTEM",
      actorKind: "system",
      action: "trip:travellers:replaced-unavailable",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { removed, added },
    });
  }
  return { removed, added };
}
