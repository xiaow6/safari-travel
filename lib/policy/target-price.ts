/**
 * Target price (Navan study P3, display only: no rewards or incentives).
 *
 * For a search, a reference price per leg:
 *   hotels   the stay's hotel cap (nightly caps × nights × rooms) where the
 *            organisation's caps cover every night;
 *   otherwise (flights, uncapped hotels) the median of the options returned.
 * The chosen option's saving is referenceZar − amountZar. Searches return
 * `targetPrice`; at submission each searched leg's target and saving are
 * stored on trip.policy and policyAtSubmission (lib/policy/alternatives.ts).
 */
import type { HotelCapPolicy, LegTargetPrice, TargetPrice, Trip } from "../db/schema";
import type { FlightOffer, HotelOffer, OfferLookup } from "../providers/types";
import { getInventoryProvider } from "../providers";
import { stayCap } from "./hotel-caps";
import { hotelCapsForTrip } from "./trip";

const round2 = (value: number) => Math.round(value * 100) / 100;

export function median(values: readonly number[]): number | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return round2(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

export function flightTargetPrice(offers: readonly FlightOffer[]): TargetPrice {
  const reference = median(offers.map((offer) => offer.totalForPaxZar));
  return { referenceZar: reference, basis: reference === null ? null : "median", optionCount: offers.length };
}

export function hotelTargetPrice(offers: readonly HotelOffer[], caps: HotelCapPolicy | null | undefined): TargetPrice {
  const first = offers[0];
  const cap = first ? stayCap(caps, { city: first.city, checkIn: first.checkIn, nights: first.nights, rooms: first.rooms }) : undefined;
  if (cap) return { referenceZar: cap.allowedZar, basis: "hotel-cap", optionCount: offers.length };
  const reference = median(offers.map((offer) => offer.totalForStayZar));
  return { referenceZar: reference, basis: reference === null ? null : "median", optionCount: offers.length };
}

/** Target for the search a leg's offer came from; null for legs without a searched offer. */
export async function legTargetPrices(trip: Trip): Promise<LegTargetPrice[]> {
  const inventory = getInventoryProvider();
  const caps = hotelCapsForTrip(trip);
  const out: LegTargetPrice[] = [];
  for (const [legIndex, leg] of trip.bookings.entries()) {
    if ((leg.kind !== "flight" && leg.kind !== "hotel") || leg.status === "cancelled" || !leg.offerId || !inventory.searchOf) continue;
    const search: OfferLookup[] = (await inventory.searchOf(leg.offerId)) ?? [];
    const target = leg.kind === "flight"
      ? flightTargetPrice(search.flatMap((found) => (found.kind === "flight" ? [found.offer] : [])))
      : hotelTargetPrice(search.flatMap((found) => (found.kind === "hotel" ? [found.offer] : [])), caps);
    out.push({
      legIndex, kind: leg.kind, vendor: leg.vendor, amountZar: leg.amountZar, ...target,
      savingZar: target.referenceZar === null ? null : round2(target.referenceZar - leg.amountZar),
    });
  }
  return out;
}
