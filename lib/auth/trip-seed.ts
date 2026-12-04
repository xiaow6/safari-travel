/**
 * Required-mode whitelist for the client-supplied `tripSeed` of
 * POST /api/trips/start. Demo mode does not call this: the presentation keeps
 * passing its fixtures straight to the runner.
 *
 * Fields not listed here are dropped (the runner drops them too). Fields that
 * would move money, visibility or approval to someone else are checked
 * against the signed-in user and refused explicitly instead of ignored.
 * Call inside db.tx so the checks and the creation see the same state.
 */
import { db } from "../db/store";
import type { BookingLeg, PipelineKind, User } from "../db/schema";
import { canOperateTrip, forbidden, holdsGrantFrom, notFoundTrip, orgTrip } from "./access";

export const MAX_TRAVELLERS = 50;
const MAX_BOOKINGS = 20;
const BOOKING_KINDS = new Set<BookingLeg["kind"]>(["flight", "hotel", "ground", "visa", "meal"]);
const PATTERNS = new Set(["01", "02", "03", "04", "05", "06"]);
const BRIEF_FIELDS = ["purpose", "arriveByLocal", "departByLocal", "notes"] as const;

const badRequest = (error: string) => Response.json({ error }, { status: 400 });
const conflict = (error: string) => Response.json({ error }, { status: 409 });
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const shortText = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
const isActiveMember = (user: User | undefined, orgId: string): user is User =>
  !!user && user.orgId === orgId && !user.deactivatedAt;

function isTravelDate(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 40) return false;
  if (!/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

function cleanBooking(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  const { kind, vendor, amountZar, vatZar, metadata } = value;
  if (!BOOKING_KINDS.has(kind as BookingLeg["kind"]) || !shortText(vendor, 120)) return null;
  if (typeof amountZar !== "number" || !Number.isFinite(amountZar) || amountZar <= 0 || amountZar > 10_000_000) return null;
  if (vatZar !== undefined && (typeof vatZar !== "number" || !Number.isFinite(vatZar) || vatZar < 0 || vatZar > amountZar)) return null;
  if (metadata !== undefined && (!isPlainObject(metadata) || JSON.stringify(metadata).length > 4_000)) return null;
  // reference / status / heldUntil are server-owned: never taken from the client.
  return { kind, vendor, amountZar, ...(vatZar !== undefined ? { vatZar } : {}), metadata: metadata ?? {} };
}

/**
 * Returns the seed to hand to the runner, or the Response to send.
 * - 400: malformed values, travellers outside the organisation or deactivated
 * - 403: another person's cost centre, or an owner the actor may not book for
 * - 404: a sourceTripId the actor cannot operate (same as a missing trip)
 * - 409: a source trip that is not finished/paid or already has a claim
 */
export function sanitiseTripSeed(actor: User, pipeline: PipelineKind, raw: unknown): Record<string, unknown> | Response {
  if (raw === undefined || raw === null) raw = {};
  if (!isPlainObject(raw)) return badRequest("tripSeed must be an object");
  const seed: Record<string, unknown> = {};

  // Owner: the actor, or a grantor the actor holds a valid on-behalf grant from.
  let owner: User = actor;
  if (raw.ownerId !== undefined && raw.ownerId !== actor.id) {
    const candidate = db.state.users.find((user) => user.id === raw.ownerId);
    if (typeof raw.ownerId !== "string" || !isActiveMember(candidate, actor.orgId) || !holdsGrantFrom(actor, candidate.id)) {
      return forbidden(`${actor.id} has no valid on-behalf grant to book for ${String(raw.ownerId)}`);
    }
    owner = candidate;
    seed.ownerId = owner.id;
  }

  // Expense claims may point at a finished booking the actor can operate.
  if (raw.sourceTripId !== undefined) {
    if (pipeline !== "expense") return badRequest("sourceTripId is only valid for an expense claim");
    const source = typeof raw.sourceTripId === "string" ? orgTrip(actor, raw.sourceTripId) : undefined;
    if (!source || !canOperateTrip(actor, source)) return notFoundTrip();
    if (source.pipeline !== "booking" || source.stage !== "done" || !source.paymentRecord) {
      return conflict("Finish the booking workflow before starting expense reconciliation.");
    }
    if (owner.id !== source.ownerId) {
      if (raw.ownerId !== undefined) return forbidden("An expense claim belongs to the owner of its booking.");
      const sourceOwner = db.state.users.find((user) => user.id === source.ownerId);
      if (!isActiveMember(sourceOwner, actor.orgId) || !holdsGrantFrom(actor, sourceOwner.id)) {
        return forbidden(`${actor.id} has no valid on-behalf grant to claim for ${source.ownerId}`);
      }
      owner = sourceOwner;
      seed.ownerId = owner.id;
    }
    if (db.state.trips.some((trip) => trip.pipeline === "expense" && trip.sourceTripId === source.id)) {
      return conflict("This booking already has an expense claim.");
    }
    seed.sourceTripId = source.id;
  }

  // Cost centre: always the owner's own. A different one is refused, not ignored.
  if (raw.costCentreId !== undefined && raw.costCentreId !== owner.costCentreId) {
    return forbidden(`Trips for ${owner.id} are charged to ${owner.costCentreId}; another cost centre is not allowed.`);
  }
  seed.costCentreId = owner.costCentreId;

  // Travellers: active people in the same organisation; they can then see the trip.
  if (raw.paxCount !== undefined) {
    if (!Number.isInteger(raw.paxCount) || (raw.paxCount as number) < 1 || (raw.paxCount as number) > MAX_TRAVELLERS) {
      return badRequest(`paxCount must be a whole number from 1 to ${MAX_TRAVELLERS}`);
    }
    seed.paxCount = raw.paxCount;
  }
  if (raw.travellerIds !== undefined) {
    const ids = raw.travellerIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_TRAVELLERS || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) {
      return badRequest(`travellerIds must list 1 to ${MAX_TRAVELLERS} different people`);
    }
    const invalid = ids.filter((id) => !isActiveMember(db.state.users.find((user) => user.id === id), actor.orgId));
    if (invalid.length) return badRequest(`Unknown or deactivated travellers: ${invalid.join(", ")}`);
    seed.travellerIds = [...ids];
  } else if (typeof seed.paxCount === "number" && seed.paxCount > 1) {
    // Same selection the runner makes (actor's department), limited to active colleagues.
    const peers = db.state.users
      .filter((user) => user.department === actor.department && user.id !== actor.id && isActiveMember(user, actor.orgId))
      .slice(0, seed.paxCount - 1)
      .map((user) => user.id);
    seed.travellerIds = [actor.id, ...peers];
  } else if (owner.id !== actor.id && seed.paxCount === undefined) {
    // Booking or claiming for someone else: they travel, not the delegate.
    seed.travellerIds = [owner.id];
  }

  for (const key of ["origin", "destination"] as const) {
    if (raw[key] === undefined) continue;
    if (!shortText(raw[key], 120)) return badRequest(`${key} must be text of at most 120 characters`);
    seed[key] = raw[key];
  }
  for (const key of ["startDate", "endDate"] as const) {
    if (raw[key] === undefined) continue;
    if (!isTravelDate(raw[key])) return badRequest(`${key} must be a date (YYYY-MM-DD)`);
    seed[key] = raw[key];
  }

  if (raw.bookings !== undefined) {
    if (!Array.isArray(raw.bookings) || raw.bookings.length > MAX_BOOKINGS) return badRequest(`bookings must be a list of at most ${MAX_BOOKINGS} legs`);
    const legs = raw.bookings.map(cleanBooking);
    if (legs.some((leg) => leg === null)) return badRequest("Each booking needs a known kind, a vendor and a positive amount");
    seed.bookings = legs;
  }

  if (raw.brief !== undefined) {
    if (!isPlainObject(raw.brief)) return badRequest("brief must be an object");
    const brief: Record<string, string> = {};
    for (const key of BRIEF_FIELDS) {
      const value = raw.brief[key];
      if (value === undefined) continue;
      if (!shortText(value, 2_000)) return badRequest(`brief.${key} must be text of at most 2000 characters`);
      brief[key] = value as string;
    }
    seed.brief = brief;
  }

  if (raw.approvalWorkflow !== undefined) {
    // Only the requested route kind; the organisation policy resolves the approvers.
    const kind = isPlainObject(raw.approvalWorkflow) ? raw.approvalWorkflow.kind : undefined;
    if (pipeline !== "booking" || !["self", "single", "dual"].includes(kind as string)) {
      return badRequest("approvalWorkflow.kind must be self, single or dual on a booking");
    }
    seed.approvalWorkflow = { kind };
  }

  if (raw.seedReceipts !== undefined) {
    // Sample receipts are presentation data. With real sign-in they would be
    // fabricated expenses, so the scenario 06 card cannot create them.
    if (typeof raw.seedReceipts !== "boolean") return badRequest("seedReceipts must be true or false");
    if (raw.seedReceipts) {
      return forbidden("Sample receipts are only available in the demonstration. Start a claim from a finished booking instead.");
    }
  }

  if (raw.pattern !== undefined) {
    if (!PATTERNS.has(raw.pattern as string)) return badRequest("pattern must be 01 to 06");
    seed.pattern = raw.pattern;
  }

  return seed;
}
