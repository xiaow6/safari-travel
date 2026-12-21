/**
 * The only place a trip's cart is reserved or paid.
 *
 * Both the agent tools (reserve_*, charge_card) and the pipeline runner
 * (entering Book, the set-payment effect) call these functions, so every
 * reservation and payment passes the same approval check, goes through the
 * current provider and is written back to the trip the same way.
 */

import { bookingIdentityFor, travellersReadyForBooking } from "../profile";
import { getAuthMode } from "../server/config";
import type { BookingIdentity } from "./types";
import { businessNowIso } from "../pipeline/clock";
import type { BookingLeg, Trip } from "../db/schema";
import { appendAudit } from "../db/store";
import { assertBookingAuthorised } from "../pipeline/approval";
import { getPaymentProvider, getReservationProvider } from "./index";

/** A leg needs a reservation until it carries a supplier reference beyond the draft stage. */
export function needsReservation(leg: BookingLeg): boolean {
  return !leg.reference || leg.status === "draft";
}

/**
 * Reserve the given legs (default: the whole cart) that are not yet reserved.
 * Already held or confirmed legs are left unchanged. Returns the legs reserved
 * by this call. Throws before contacting the provider if booking is not authorised.
 */
/**
 * With real sign-in, the identity of every traveller whose profile is
 * complete, read through lib/profile bookingIdentityFor so each read is in
 * the access trail. Passed to the provider with the reservation and never
 * stored on the trip. Demonstration sign-in reads none.
 */
function passengerIdentities(trip: Trip): BookingIdentity[] | undefined {
  if (getAuthMode() !== "required") return undefined;
  const ready = travellersReadyForBooking(trip).travellers.filter((traveller) => traveller.ready);
  return ready.map((traveller) => ({ travellerId: traveller.travellerId, ...bookingIdentityFor(trip, traveller.travellerId, "SYSTEM", "reservation") }));
}

export async function reserveBookings(trip: Trip, legs: readonly BookingLeg[] = trip.bookings): Promise<BookingLeg[]> {
  assertBookingAuthorised(trip);
  const provider = getReservationProvider();
  const reserved: BookingLeg[] = [];
  const identities = legs.some(needsReservation) ? passengerIdentities(trip) : undefined;
  for (const leg of legs) {
    if (!needsReservation(leg)) continue;
    const legIndex = trip.bookings.indexOf(leg);
    if (legIndex < 0) throw new Error("Booking leg does not belong to this trip.");
    const result = await provider.reserve({
      tripId: trip.id,
      legIndex,
      kind: leg.kind,
      vendor: leg.vendor,
      amountZar: leg.amountZar,
      ...(offerIdOf(leg) ? { offerId: offerIdOf(leg) } : {}),
      travellerIds: [...trip.travellerIds],
      ...(identities?.length ? { identities } : {}),
      idempotencyKey: `reserve:${trip.id}:${legIndex}:${leg.vendor}:${leg.amountZar}`,
    });
    // A planned flight's reference is its flight number; keep it once the PNR replaces it.
    if (leg.kind === "flight" && leg.reference && !leg.metadata.flightCode) leg.metadata.flightCode = leg.reference;
    leg.reference = result.reference;
    leg.status = result.status;
    leg.heldUntil = result.holdExpiresAt;
    if (result.supplierOrderId) leg.metadata.supplierOrderId = result.supplierOrderId;
    reserved.push(leg);
  }
  if (reserved.length > 0) {
    // Record where each reserved leg's offer came from, for audit and for
    // labelling simulated data. Legacy legs have no source or offer.
    appendAudit({
      orgId: trip.orgId,
      actorId: "SYSTEM",
      actorKind: "system",
      action: "booking:reserved",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: {
        reservationProvider: provider.id,
        legs: reserved.map((leg) => ({
          legIndex: trip.bookings.indexOf(leg),
          kind: leg.kind,
          reference: leg.reference,
          source: leg.source ?? null,
          offerId: offerIdOf(leg) ?? null,
          quotedAt: leg.quotedAt ?? null,
          quoteExpiresAt: leg.quoteExpiresAt ?? null,
        })),
      },
    });
  }
  return reserved;
}

/** Offer a leg was built from; older records kept it in metadata, if at all. */
function offerIdOf(leg: BookingLeg): string | undefined {
  if (leg.offerId) return leg.offerId;
  return typeof leg.metadata.offerId === "string" ? leg.metadata.offerId : undefined;
}

export type PaymentRecord = NonNullable<Trip["paymentRecord"]>;

/**
 * Charge the cart total once. A trip that already has a payment record keeps
 * it unchanged. On settlement every non-cancelled leg becomes confirmed.
 * Throws before contacting the provider if booking is not authorised.
 */
export async function settleTripPayment(trip: Trip): Promise<PaymentRecord> {
  assertBookingAuthorised(trip);
  if (trip.paymentRecord) return trip.paymentRecord;
  const chargedZar = trip.bookings.reduce((sum, leg) => sum + leg.amountZar, 0);
  const result = await getPaymentProvider().charge({
    tripId: trip.id,
    amount: { amount: chargedZar, currency: "ZAR" },
    idempotencyKey: `charge:${trip.id}`,
  });
  if (result.status !== "settled") {
    throw new Error(`Payment not settled: ${result.failureReason ?? result.status}.`);
  }
  trip.paymentRecord = {
    chargedZar,
    cardLast4: result.cardLast4 ?? "",
    settledAt: result.settledAt ?? businessNowIso(),
    reference: result.reference,
  };
  for (const leg of trip.bookings) {
    if (leg.status !== "cancelled") leg.status = "confirmed";
  }
  return trip.paymentRecord;
}
