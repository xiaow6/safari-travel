/**
 * Offers the server issued for a trip.
 *
 * Every flight / hotel search made for a trip (agent tools with a trip
 * context, /api/inventory/* with ?tripId=) records the offers it returned on
 * the trip. In required sign-in mode a cart change must name one of these
 * offers, unexpired; its price, supplier and VAT come from the server's quote,
 * never from the client.
 *
 * Stored on the trip record (`issuedOffers`) without a schema entry yet
 * (lib/db/schema.ts is owned elsewhere); see TripOfferLedger.
 */
import type { Trip } from "../db/schema";
import { businessNowMs } from "../travel/time";
import { getInventoryProvider } from "./index";
import type { OfferLookup } from "./types";

export interface IssuedOffer {
  offerId: string;
  kind: "flight" | "hotel";
  issuedAt: string;
  quoteExpiresAt: string;
}

/** Trip field this module stores. To be declared on Trip in lib/db/schema.ts. */
export interface TripOfferLedger {
  issuedOffers?: IssuedOffer[];
}

/** Most offers kept per trip; the oldest are dropped first. */
export const MAX_ISSUED_OFFERS_PER_TRIP = 300;

const ledger = (trip: Trip) => trip as Trip & TripOfferLedger;

export function issuedOffersOf(trip: Trip): IssuedOffer[] {
  return ledger(trip).issuedOffers ?? [];
}

/** Remember offers a search returned for this trip. Drops expired entries. Call inside db.tx. */
export function recordIssuedOffers(trip: Trip, kind: IssuedOffer["kind"], offers: ReadonlyArray<{ offerId: string; quoteExpiresAt: string }>): void {
  const now = businessNowMs();
  const issuedAt = new Date().toISOString();
  const kept = issuedOffersOf(trip).filter((o) => Date.parse(o.quoteExpiresAt) > now && !offers.some((n) => n.offerId === o.offerId));
  const added = offers.map((o) => ({ offerId: o.offerId, kind, issuedAt, quoteExpiresAt: o.quoteExpiresAt }));
  ledger(trip).issuedOffers = [...kept, ...added].slice(-MAX_ISSUED_OFFERS_PER_TRIP);
}

export type IssuedOfferCheck =
  | { ok: true; found: OfferLookup }
  | { ok: false; code: "offer_not_issued" | "offer_unknown" | "offer_expired"; message: string };

/** An offer this trip was issued, still valid. */
export async function resolveIssuedOffer(trip: Trip, offerId: unknown): Promise<IssuedOfferCheck> {
  const id = typeof offerId === "string" ? offerId : "";
  const searchAgain = "Search again and choose a current offer.";
  if (!id || !issuedOffersOf(trip).some((o) => o.offerId === id)) {
    return { ok: false, code: "offer_not_issued", message: `Offer ${id || "(none)"} was not issued for this trip. ${searchAgain}` };
  }
  const found = await getInventoryProvider().getOffer(id);
  if (!found) return { ok: false, code: "offer_unknown", message: `Offer ${id} is no longer available. ${searchAgain}` };
  if (Date.parse(found.offer.quoteExpiresAt) <= businessNowMs()) {
    return { ok: false, code: "offer_expired", message: `The quote for offer ${id} expired at ${found.offer.quoteExpiresAt}. ${searchAgain}` };
  }
  return { ok: true, found };
}
