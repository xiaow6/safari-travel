/**
 * Bridges stored records (trips, cart legs, search offers) to the pure policy
 * rules in ./rules. Reads the store; changes nothing.
 */
import { db } from "../db/store";
import type { BookingLeg, Trip } from "../db/schema";
import type { FlightOffer, HotelOffer } from "../providers/types";
import { evaluateCart, evaluateOption, type PolicyContext, type PolicyEvaluation, type PolicyItem } from "./rules";

/** Policy context for a traveller and cost centre; undefined if the traveller is unknown. */
export function policyContextFor(travellerId: string, costCentreId?: string): PolicyContext | undefined {
  const traveller = db.state.users.find((u) => u.id === travellerId);
  if (!traveller) return undefined;
  const cc = db.state.costCentres.find((c) => c.id === (costCentreId ?? traveller.costCentreId));
  return { travellerTier: traveller.tier, budgetRemainingZar: cc ? cc.budgetZarFy - cc.spentZarFy : undefined };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A cart leg as the rules see it. */
export function itemFromLeg(leg: BookingLeg): PolicyItem {
  const m = leg.metadata ?? {};
  const segments = Array.isArray(m.segments) ? (m.segments as Array<Record<string, unknown>>) : [];
  const durations = [m, ...segments].map((s) => num(s.durationMinutes)).filter((d): d is number => d !== undefined);
  const cabin = [m.class, m.cabin, ...segments.map((s) => s.cabin)].find((c) => typeof c === "string") as string | undefined;
  return {
    kind: leg.kind,
    vendor: leg.vendor,
    amountZar: leg.amountZar,
    ...(leg.kind === "flight" ? { cabin: cabin ?? "eco", durationMinutes: durations.length ? Math.max(...durations) : 0 } : {}),
    ...(num(m.bee) !== undefined ? { bbeeLevel: num(m.bee) } : num(m.bbeeLevel) !== undefined ? { bbeeLevel: num(m.bbeeLevel) } : {}),
    ...(leg.kind === "hotel" && typeof m.withinPolicy === "boolean" ? { withinHotelBand: m.withinPolicy } : {}),
  };
}

export function itemFromFlightOffer(offer: FlightOffer): PolicyItem {
  return {
    kind: "flight", vendor: offer.carrier, amountZar: offer.totalForPaxZar, cabin: offer.classCabin,
    durationMinutes: offer.durationMinutes, ...(offer.bbeeLevel !== undefined ? { bbeeLevel: offer.bbeeLevel } : {}),
  };
}

export function itemFromHotelOffer(offer: HotelOffer): PolicyItem {
  return {
    kind: "hotel", vendor: offer.name, amountZar: offer.totalForStayZar, withinHotelBand: offer.withinPolicy,
    ...(offer.bbeeLevel !== undefined ? { bbeeLevel: offer.bbeeLevel } : {}),
  };
}

/** The trip's cart against policy; undefined when the traveller is unknown. */
export function evaluateTripPolicy(trip: Trip): PolicyEvaluation | undefined {
  const ctx = policyContextFor(trip.ownerId, trip.costCentreId);
  if (!ctx) return undefined;
  return evaluateCart(trip.bookings.map(itemFromLeg), ctx);
}

/**
 * The cart legs a search option would sit beside: every leg except the one
 * it replaces (the flight on the same route, or the hotel).
 */
export function otherLegsFor(trip: Trip | undefined, kind: "flight" | "hotel", route?: { from: string; to: string }): BookingLeg[] {
  if (!trip) return [];
  if (kind === "hotel") return trip.bookings.filter((b) => b.kind !== "hotel");
  const replaced = trip.bookings.findIndex((b) => b.kind === "flight" && b.metadata.from === route?.from && b.metadata.to === route?.to);
  return trip.bookings.filter((_, i) => i !== replaced);
}

/** Policy result attached to a search option. */
export function evaluateOfferForTrip(item: PolicyItem, others: readonly BookingLeg[], ctx: PolicyContext) {
  return evaluateOption(item, others.map(itemFromLeg), ctx);
}
