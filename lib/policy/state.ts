/**
 * trip.policy: the current cart against policy, kept on the trip so the UI
 * reads one stored result instead of the last evaluate_policy tool output.
 * Refresh it wherever the cart changes at plan and at submission.
 */
import type { Trip, TripPolicyState } from "../db/schema";
import { destinationNoticeForTrip } from "./destinations";
import { submissionNeedsJustification } from "./justification";
import { capCheckFor, evaluateTripPolicy } from "./trip";

/** Recompute trip.policy from the cart as it is now. Call inside db.tx. */
export function refreshTripPolicy(trip: Trip): TripPolicyState | undefined {
  if (trip.pipeline === "expense") return undefined;
  const evaluation = evaluateTripPolicy(trip);
  if (!evaluation) {
    delete trip.policy;
    return undefined;
  }
  // Alternatives (lib/policy/alternatives.ts) are searched, so they are not
  // recomputed here; they are kept while the legs they describe are unchanged.
  const previous = trip.policy?.alternatives;
  const alternatives = previous?.every((entry) => {
    const leg = trip.bookings[entry.legIndex];
    return leg && leg.status !== "cancelled" && leg.vendor === entry.vendor && leg.amountZar === entry.amountZar;
  }) ? previous : undefined;
  trip.policy = {
    outcome: evaluation.outcome,
    results: evaluation.results,
    totalZar: trip.bookings.reduce((sum, leg) => sum + (Number.isFinite(leg.amountZar) ? leg.amountZar : 0), 0),
    justificationRequired: trip.bookings.length > 0 && submissionNeedsJustification(trip),
    destination: destinationNoticeForTrip(trip),
    cap: capCheckFor(trip)!,
    ...(alternatives ? { alternatives } : {}),
  };
  return trip.policy;
}
