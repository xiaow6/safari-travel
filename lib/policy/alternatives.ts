/**
 * Approval-page data: for each flight / hotel leg that is not within policy,
 * the cheapest option of the search it came from (same route, dates, cabin,
 * stay) that would be within policy in its place. Judged exactly as search
 * options are (evaluateOption on the cart it would produce).
 *
 * Legs without an offer (scenario fixtures, ground, visa) have no search to
 * compare with; they are listed with `alternative: null` when out of policy.
 */
import type { LegAlternative, Trip } from "../db/schema";
import { getInventoryProvider } from "../providers";
import { evaluateOfferForTrip, itemFromFlightOffer, itemFromHotelOffer, itemFromLeg, policyContextFor } from "./trip";
import { evaluateOption } from "./rules";
import { legTargetPrices } from "./target-price";

export async function computeAlternatives(trip: Trip): Promise<LegAlternative[]> {
  const ctx = policyContextFor(trip.ownerId, trip.costCentreId, trip);
  if (!ctx) return [];
  const inventory = getInventoryProvider();
  const out: LegAlternative[] = [];
  for (const [legIndex, leg] of trip.bookings.entries()) {
    if ((leg.kind !== "flight" && leg.kind !== "hotel") || leg.status === "cancelled") continue;
    const others = trip.bookings.filter((other, i) => i !== legIndex && other.status !== "cancelled");
    const own = evaluateOption(itemFromLeg(leg, trip), others.map((other) => itemFromLeg(other, trip)), ctx);
    if (own.outcome === "within") continue;
    const entry: LegAlternative = { legIndex, kind: leg.kind, vendor: leg.vendor, amountZar: leg.amountZar, outcome: own.outcome, alternative: null };
    const search = leg.offerId && inventory.searchOf ? await inventory.searchOf(leg.offerId) : undefined;
    let best: { offerId: string; vendor: string; label: string; amountZar: number; quoteExpiresAt: string } | undefined;
    for (const found of search ?? []) {
      if (found.kind !== leg.kind || found.offer.offerId === leg.offerId) continue;
      const candidate = found.kind === "flight"
        ? { item: itemFromFlightOffer(found.offer), vendor: found.offer.carrier, label: found.offer.flightCode, amountZar: found.offer.totalForPaxZar }
        : { item: itemFromHotelOffer(found.offer), vendor: found.offer.name, label: found.offer.name, amountZar: found.offer.totalForStayZar };
      if (evaluateOfferForTrip(candidate.item, others, ctx, trip).outcome !== "within") continue;
      if (!best || candidate.amountZar < best.amountZar) {
        best = { offerId: found.offer.offerId, vendor: candidate.vendor, label: candidate.label, amountZar: candidate.amountZar, quoteExpiresAt: found.offer.quoteExpiresAt };
      }
    }
    if (best) entry.alternative = { ...best, savingZar: leg.amountZar - best.amountZar };
    out.push(entry);
  }
  return out;
}

/**
 * Store the alternatives and target prices (lib/policy/target-price.ts) on trip.policy and, when the trip has a submission
 * record for this round, on policyAtSubmission. Call inside db.tx.
 */
export async function recordAlternatives(trip: Trip): Promise<LegAlternative[]> {
  const alternatives = await computeAlternatives(trip);
  const targetPrices = await legTargetPrices(trip);
  if (trip.policy) Object.assign(trip.policy, { alternatives, targetPrices });
  if (trip.policyAtSubmission && trip.policyAtSubmission.round === (trip.approvalWorkflow?.round ?? 1)) {
    trip.policyAtSubmission.alternatives = structuredClone(alternatives);
    trip.policyAtSubmission.targetPrices = structuredClone(targetPrices);
  }
  return alternatives;
}
