/**
 * Cart legs built from server offers. Price, supplier, schedule, VAT and
 * quote all come from the offer; nothing is taken from the caller.
 */
import type { BookingLeg } from "../db/schema";
import { vatForBookingLeg, type VatContext } from "../tax/vat";
import type { FlightOffer, HotelOffer, OfferLookup } from "./types";

export function legFromFlightOffer(f: FlightOffer, vatContext: VatContext = {}): BookingLeg {
  const metadata = {
    flightCode: f.flightCode,
    from: f.from,
    to: f.to,
    date: f.departureDate,
    depTime: f.depTime,
    arrTime: f.arrTime,
    arrivalDate: f.arrivalDate,
    departureAt: f.departureAt,
    arrivalAt: f.arrivalAt,
    departureTimeZone: f.departureTimeZone,
    arrivalTimeZone: f.arrivalTimeZone,
    cabin: f.classCabin,
    class: f.classCabin,
    pax: f.passengers,
    durationMinutes: f.durationMinutes,
    arrivalDayOffset: f.arrivalDayOffset,
    bee: f.bbeeLevel,
    ...(f.stops !== undefined ? { stops: f.stops } : {}),
    ...(f.via ? { via: f.via, layoverMinutes: f.layoverMinutes } : {}),
    ...(f.baggage ? { baggage: f.baggage } : {}),
    ...(f.fareRules ? { fareRules: f.fareRules } : {}),
    simulated: f.source === "demo",
  };
  const vat = vatForBookingLeg({ kind: "flight", amountZar: f.totalForPaxZar, metadata }, vatContext);
  return {
    kind: "flight",
    vendor: f.carrier,
    amountZar: f.totalForPaxZar,
    vatZar: vat.vatZar,
    vatCategory: vat.category,
    status: "draft",
    offerId: f.offerId,
    quotedAt: f.quotedAt,
    quoteExpiresAt: f.quoteExpiresAt,
    source: f.source,
    metadata,
  };
}

export function legFromHotelOffer(h: HotelOffer, vatContext: VatContext = {}): BookingLeg {
  const metadata = {
    area: h.area,
    city: h.city,
    rooms: h.rooms,
    nights: h.nights,
    checkIn: h.checkIn,
    checkOut: h.checkOut,
    timeZone: h.timeZone,
    rating: h.rating,
    bee: h.bbeeLevel,
    withinPolicy: h.withinPolicy,
    simulated: h.source === "demo",
  };
  const vat = vatForBookingLeg({ kind: "hotel", amountZar: h.totalForStayZar, metadata }, vatContext);
  return {
    kind: "hotel",
    vendor: h.name,
    amountZar: h.totalForStayZar,
    vatZar: vat.vatZar,
    vatCategory: vat.category,
    status: "draft",
    offerId: h.offerId,
    quotedAt: h.quotedAt,
    quoteExpiresAt: h.quoteExpiresAt,
    source: h.source,
    metadata,
  };
}

export function legFromOffer(found: OfferLookup, vatContext: VatContext = {}): BookingLeg {
  return found.kind === "flight" ? legFromFlightOffer(found.offer, vatContext) : legFromHotelOffer(found.offer, vatContext);
}
