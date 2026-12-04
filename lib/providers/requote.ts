/**
 * Re-quote a trip's lapsed offers: search the same flight and stay again and
 * replace each unreserved flight / hotel leg whose quote has expired with the
 * same supplier's current offer. Used by the owner's "requote" operation
 * (lib/pipeline/stages.ts); the trip stays at its stage.
 *
 * Price, VAT and quote come from the provider, as for any cart change. A
 * flight or hotel no longer offered is refused (code "requote_unavailable")
 * and the cart is left unchanged; the owner then chooses again at PLAN.
 */
import type { BookingLeg, Trip } from "../db/schema";
import { getInventoryProvider, providerNowMs } from "./index";
import { needsReservation } from "./fulfilment";
import { recordIssuedOffers } from "./issued";
import { legFromFlightOffer, legFromHotelOffer } from "./offer-legs";
import type { CabinClass } from "./types";

export type RequoteErrorCode = "no_expired_quotes" | "requote_unavailable";

export class RequoteError extends Error {
  constructor(message: string, readonly code: RequoteErrorCode) {
    super(message);
    this.name = "RequoteError";
  }
}

export interface RequotedLeg {
  index: number;
  kind: "flight" | "hotel";
  vendor: string;
  fromOfferId: string;
  toOfferId: string;
  fromZar: number;
  toZar: number;
  quoteExpiresAt: string;
}

/** Unreserved flight / hotel legs from an offer whose quote has lapsed at `nowMs`. */
export function expiredQuoteLegs(trip: Trip, nowMs = providerNowMs()): number[] {
  return trip.bookings.flatMap((leg, index) =>
    (leg.kind === "flight" || leg.kind === "hotel") && leg.offerId && needsReservation(leg) &&
    leg.quoteExpiresAt && Date.parse(leg.quoteExpiresAt) <= nowMs ? [index] : []);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Replace every lapsed leg. All or nothing: when one cannot be re-quoted the
 * trip is not changed. Call inside db.tx. Throws RequoteError.
 */
export async function requoteExpiredLegs(trip: Trip): Promise<RequotedLeg[]> {
  const indexes = expiredQuoteLegs(trip);
  if (indexes.length === 0) throw new RequoteError("No quote on this trip has expired; there is nothing to re-quote.", "no_expired_quotes");
  const inventory = getInventoryProvider();
  const vatContext = { origin: trip.origin, destination: trip.destination };
  const next = [...trip.bookings];
  const changes: RequotedLeg[] = [];
  const issued: Record<"flight" | "hotel", Array<{ offerId: string; quoteExpiresAt: string }>> = { flight: [], hotel: [] };
  for (const index of indexes) {
    const leg = trip.bookings[index];
    const m = leg.metadata ?? {};
    let fresh: BookingLeg | undefined;
    if (leg.kind === "flight") {
      const { offers } = await inventory.searchFlights({
        origin: str(m.from), destination: str(m.to), passengers: Number(m.pax) || 1,
        cabin: (str(m.cabin) || str(m.class) || "eco") as CabinClass, departureDate: str(m.date).slice(0, 10),
      });
      const offer = offers.find((o) => o.flightCode === m.flightCode && o.carrier === leg.vendor);
      if (offer) fresh = legFromFlightOffer(offer, vatContext);
    } else {
      const { offers } = await inventory.searchHotels({
        city: str(m.city), checkIn: str(m.checkIn).slice(0, 10), checkOut: str(m.checkOut).slice(0, 10), rooms: Number(m.rooms) || 1,
      });
      const offer = offers.find((o) => o.name === leg.vendor);
      if (offer) fresh = legFromHotelOffer(offer, vatContext);
    }
    if (!fresh) {
      throw new RequoteError(`${leg.vendor} is no longer offered for this ${leg.kind === "flight" ? "flight" : "stay"}. Choose another option at planning.`, "requote_unavailable");
    }
    next[index] = fresh;
    issued[leg.kind as "flight" | "hotel"].push({ offerId: fresh.offerId!, quoteExpiresAt: fresh.quoteExpiresAt! });
    changes.push({
      index, kind: leg.kind as "flight" | "hotel", vendor: leg.vendor,
      fromOfferId: leg.offerId!, toOfferId: fresh.offerId!, fromZar: leg.amountZar, toZar: fresh.amountZar,
      quoteExpiresAt: fresh.quoteExpiresAt!,
    });
  }
  trip.bookings = next;
  trip.totalZar = next.reduce((sum, leg) => sum + leg.amountZar, 0);
  if (issued.flight.length) recordIssuedOffers(trip, "flight", issued.flight);
  if (issued.hotel.length) recordIssuedOffers(trip, "hotel", issued.hotel);
  return changes;
}
