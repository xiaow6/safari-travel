/**
 * The one place that decides what a trip response contains for the reader.
 *
 * Full access (admin, owner/delegate, approver, finance on expense work)
 * gets the trip as stored. A listed traveller who is none of those gets the
 * itinerary only, built from an explicit whitelist so a field added to Trip
 * later stays hidden until it is added here on purpose:
 *   no amounts, VAT, totals, caps, payment record, approvals, approval route
 *   or notes, policy results, stage explanations, cost centre, prompt or
 *   brief notes, and no other traveller's document status.
 */
import { db } from "../db/store";
import type { BookingLeg, Trip, User } from "../db/schema";
import { tripAccess, type ActorContext } from "./access";

/** Itinerary keys kept from a booking leg's metadata. None of them is a price. */
const ITINERARY_METADATA = new Set([
  "dep", "from", "to", "flightCode", "date", "depTime", "arrTime", "durationMinutes", "arrivalDayOffset",
  "cabin", "class", "pax", "simulated", "roundTrip", "returnDate", "returnFrom", "returnTo",
  "rooms", "nights", "extraNights", "transfers", "checkIn", "checkOut", "city", "departDate", "departureDate",
]);

function itineraryMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (key === "segments" && Array.isArray(value)) {
      out.segments = value.map((segment) => itineraryMetadata(segment && typeof segment === "object" ? segment as Record<string, unknown> : {}));
    } else if (ITINERARY_METADATA.has(key) && (value === null || ["string", "number", "boolean"].includes(typeof value))) {
      out[key] = value;
    }
  }
  return out;
}

function itineraryLeg(leg: BookingLeg) {
  return {
    kind: leg.kind,
    vendor: leg.vendor,
    ...(leg.reference ? { reference: leg.reference } : {}),
    status: leg.status ?? "draft",
    metadata: itineraryMetadata(leg.metadata),
  };
}

/** Money-free itinerary for a traveller who is not otherwise involved. */
export function travellerTripView(reader: User, trip: Trip) {
  const mine = db.state.collectionSessions.find((session) => session.tripId === trip.id && session.travellerId === reader.id);
  return {
    view: "traveller" as const,
    id: trip.id,
    pipeline: trip.pipeline ?? "booking",
    stage: trip.stage,
    status: trip.status,
    origin: trip.origin,
    destination: trip.destination,
    startDate: trip.startDate,
    endDate: trip.endDate,
    purpose: trip.brief?.purpose,
    travellerIds: [...trip.travellerIds],
    travellers: trip.travellerIds.map((id) => {
      const user = db.state.users.find((candidate) => candidate.id === id && candidate.orgId === trip.orgId);
      return {
        id,
        firstName: user?.firstName ?? "",
        lastName: user?.lastName ?? "",
        // Document status is personal: only the reader's own.
        ...(id === reader.id ? { hasPassport: Boolean(user?.passportEnc) } : {}),
      };
    }),
    bookings: trip.bookings.map(itineraryLeg),
    myInfoCollection: mine ? { status: mine.status } : null,
    updatedAt: trip.updatedAt,
  };
}

export type TravellerTripView = ReturnType<typeof travellerTripView>;

/**
 * Shape a trip for the reader: the stored trip for full access (and always
 * in demo mode), travellerTripView for a traveller-only reader. Every route
 * that returns trips to a possible traveller goes through this.
 */
export function tripViewFor(ctx: ActorContext, trip: Trip): Trip | TravellerTripView {
  if (!ctx.required || tripAccess(ctx.user, trip) === "full") return trip;
  return travellerTripView(ctx.user, trip);
}

export const isLimitedView = (view: Trip | TravellerTripView): view is TravellerTripView =>
  (view as TravellerTripView).view === "traveller";

/** True when the reader sees the money-free view (exports use it to drop amounts). */
export function isTravellerView(ctx: ActorContext, trip: Trip): boolean {
  return ctx.required && tripAccess(ctx.user, trip) === "traveller";
}
