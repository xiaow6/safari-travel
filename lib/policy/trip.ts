/**
 * Bridges stored records (trips, cart legs, search offers) to the pure policy
 * rules in ./rules. Reads the store; changes nothing.
 */
import { businessNowIso } from "../pipeline/clock";
import { db } from "../db/store";
import type { BookingLeg, HotelCapPolicy, PolicyCapCheck, Trip } from "../db/schema";
import { resolveCity } from "../agents/inventory-gen";
import type { FlightOffer, HotelOffer } from "../providers/types";
import { destinationNoticeForTrip, orgRestrictedDestinations } from "./destinations";
import { budgetPosition } from "./budget";
import { evaluateCart, evaluateOption, TIER_CAP_ZAR, type PolicyContext, type PolicyEvaluation, type PolicyItem } from "./rules";

/** The organisation's current hotel caps, if it has any. */
export function orgHotelCaps(orgId: string): HotelCapPolicy | null {
  return db.state.organizations.find((org) => org.id === orgId)?.hotelCaps ?? null;
}

/**
 * Hotel caps that apply to a trip: those recorded when it was submitted,
 * otherwise the organisation's current caps. A cap change therefore reaches
 * new searches and unsubmitted trips only.
 */
export function hotelCapsForTrip(trip: Trip): HotelCapPolicy | null {
  // A trip still at PLAN (never submitted, or a submission that failed) uses current caps.
  const submitted = trip.policyAtSubmission && (trip.stage ?? "plan") !== "plan";
  return submitted ? trip.policyAtSubmission!.hotelCaps : orgHotelCaps(trip.orgId);
}

/**
 * Policy context for a traveller and cost centre; undefined if the traveller
 * is unknown. With a trip, hotel caps follow hotelCapsForTrip.
 */
export function policyContextFor(travellerId: string, costCentreId?: string, trip?: Trip): PolicyContext | undefined {
  const traveller = db.state.users.find((u) => u.id === travellerId);
  if (!traveller) return undefined;
  const cc = db.state.costCentres.find((c) => c.id === (costCentreId ?? traveller.costCentreId));
  return {
    travellerTier: traveller.tier,
    // Budget left: computed spend and committed trips (./budget), never the stored spentZarFy.
    budgetRemainingZar: cc ? budgetPosition(cc, { excludeTripId: trip?.id }).remainingZar : undefined,
    hotelCaps: trip ? hotelCapsForTrip(trip) : orgHotelCaps(traveller.orgId),
  };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A cart leg as the rules see it. Hotel legs without stay details take them from the trip. */
export function itemFromLeg(leg: BookingLeg, trip?: Pick<Trip, "destination" | "startDate" | "endDate">): PolicyItem {
  const m = leg.metadata ?? {};
  const segments = Array.isArray(m.segments) ? (m.segments as Array<Record<string, unknown>>) : [];
  const durations = [m, ...segments].map((s) => num(s.durationMinutes)).filter((d): d is number => d !== undefined);
  const cabin = [m.class, m.cabin, ...segments.map((s) => s.cabin)].find((c) => typeof c === "string") as string | undefined;
  return {
    kind: leg.kind,
    vendor: leg.vendor,
    amountZar: leg.amountZar,
    ...(leg.kind === "flight" ? { cabin: cabin ?? "eco", durationMinutes: durations.length ? Math.max(...durations) : 0 } : {}),
    ...(leg.kind === "flight" && typeof m.from === "string" && typeof m.to === "string" ? { from: m.from, to: m.to } : {}),
    ...(num(m.bee) !== undefined ? { bbeeLevel: num(m.bee) } : num(m.bbeeLevel) !== undefined ? { bbeeLevel: num(m.bbeeLevel) } : {}),
    ...(leg.kind === "hotel" && typeof m.withinPolicy === "boolean" ? { withinHotelBand: m.withinPolicy } : {}),
    ...(leg.kind === "hotel" ? hotelStay(m, trip) : {}),
  };
}

const DAY_MS = 86_400_000;

function hotelStay(m: Record<string, unknown>, trip?: Pick<Trip, "destination" | "startDate" | "endDate">): Pick<PolicyItem, "city" | "checkIn" | "nights" | "rooms"> {
  const city = typeof m.city === "string" && /^[A-Z]{3}$/.test(m.city) ? m.city : resolveCity(trip?.destination)?.iata;
  const checkIn = typeof m.checkIn === "string" ? m.checkIn.slice(0, 10) : trip?.startDate?.slice(0, 10);
  const tripNights = trip ? Math.round((Date.parse(trip.endDate.slice(0, 10)) - Date.parse(trip.startDate.slice(0, 10))) / DAY_MS) : undefined;
  const nights = num(m.nights) ?? (Number.isFinite(tripNights) ? tripNights : undefined);
  return { ...(city ? { city } : {}), ...(checkIn ? { checkIn } : {}), ...(nights ? { nights } : {}), rooms: num(m.rooms) ?? 1 };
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
    city: offer.city, checkIn: offer.checkIn, nights: offer.nights, rooms: offer.rooms,
    ...(offer.bbeeLevel !== undefined ? { bbeeLevel: offer.bbeeLevel } : {}),
  };
}

/** The trip's cart against policy; undefined when the traveller is unknown. */
export function evaluateTripPolicy(trip: Trip): PolicyEvaluation | undefined {
  const ctx = policyContextFor(trip.ownerId, trip.costCentreId, trip);
  if (!ctx) return undefined;
  return evaluateCart(trip.bookings.map((leg) => itemFromLeg(leg, trip)), ctx);
}

/** The cart total against the traveller's tier cap and the cost-centre budget, as numbers. */
export function capCheckFor(trip: Trip): PolicyCapCheck | undefined {
  const ctx = policyContextFor(trip.ownerId, trip.costCentreId, trip);
  if (!ctx) return undefined;
  const totalZar = trip.bookings.reduce((sum, leg) => sum + (leg.status !== "cancelled" && Number.isFinite(leg.amountZar) ? leg.amountZar : 0), 0);
  const cap = TIER_CAP_ZAR[ctx.travellerTier] ?? 0;
  const capZar = Number.isFinite(cap) ? cap : null;
  return {
    tier: ctx.travellerTier,
    capZar,
    totalZar,
    differenceZar: capZar === null ? null : capZar - totalZar,
    budgetRemainingZar: ctx.budgetRemainingZar ?? null,
  };
}

/**
 * Record the policy result and the hotel caps in force at plan → approval.
 * Call at submission, after the justification check. A new approval round
 * keeps the caps recorded the first time.
 */
export function recordPolicyAtSubmission(trip: Trip): void {
  const evaluation = evaluateTripPolicy(trip);
  if (!evaluation) return;
  trip.policyAtSubmission = {
    round: trip.approvalWorkflow?.round ?? 1,
    at: businessNowIso(),
    outcome: evaluation.outcome,
    results: evaluation.results,
    hotelCaps: structuredClone(hotelCapsForTrip(trip)),
    restrictedDestinations: structuredClone(orgRestrictedDestinations(trip.orgId)),
    destination: destinationNoticeForTrip(trip),
    ...(capCheckFor(trip) ? { cap: capCheckFor(trip) } : {}),
  };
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
export function evaluateOfferForTrip(item: PolicyItem, others: readonly BookingLeg[], ctx: PolicyContext, trip?: Trip) {
  return evaluateOption(item, others.map((leg) => itemFromLeg(leg, trip)), ctx);
}
