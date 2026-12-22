/**
 * External supplier boundary.
 *
 * Everything an inventory, booking or payment supplier would do sits behind
 * three interfaces — InventoryProvider (search), ReservationProvider
 * (hold/cancel) and PaymentProvider — each selected independently, so search
 * can come from a different source than booking and payment. The application only sees normalised offers whose
 * prices are already in ZAR; supplier-specific detail travels in the optional
 * fields below so a real implementation can carry it without changing callers.
 *
 * Field names here are Safiri's own vocabulary. A supplier implementation maps
 * its wire format onto them; nothing in this file mirrors a specific vendor API.
 */

import type { BookingLeg } from "../db/schema";

export type CabinClass = "eco" | "premium-eco" | "biz";
export type BeeLevel = 1 | 2 | 3 | 4;

/** An amount in a stated currency (ISO 4217 code, e.g. "ZAR"). */
export interface Money {
  amount: number;
  currency: string;
}

/**
 * Where an offer's data comes from. Only "demo" (simulated inventory) exists
 * today; a real supplier adds its own value (e.g. "amadeus") here. Interfaces
 * should label anything with source "demo" as simulated data.
 */
export type OfferSource = "demo";

/** Quote detail every offer carries, so a cart can refer back to it. */
export interface SupplierQuoteInfo {
  /** Identifier for this offer, needed to price or book it later. Stable for the same query and quote time. */
  offerId: string;
  /** ISO timestamp when the price was quoted. */
  quotedAt: string;
  /** ISO timestamp after which the quoted price may no longer be honoured. */
  quoteExpiresAt: string;
  source: OfferSource;
  /** Price in the supplier's own currency, before conversion to ZAR. */
  supplierPrice?: Money;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export interface FlightSearchQuery {
  /** IATA code or a city name the provider can resolve. */
  origin: string;
  destination: string;
  /** Seats needed; offers with fewer seats available are excluded. */
  passengers: number;
  cabin: CabinClass;
  /** Local departure date, YYYY-MM-DD (a full ISO timestamp is truncated to its date). */
  departureDate: string;
  /**
   * Return date for a round-trip fare. Absent = one-way. The demo provider
   * prices one-way fares only, so callers search each direction separately.
   */
  returnDate?: string;
}

export interface FlightOffer extends SupplierQuoteInfo {
  carrier: string;
  flightCode: string;
  from: string;
  to: string;
  /** Local departure / arrival time, HH:MM 24h (kept for existing screens). */
  depTime: string;
  arrTime: string;
  /** Local departure and arrival dates, YYYY-MM-DD; the arrival can be a later day. */
  departureDate: string;
  arrivalDate: string;
  /** Calendar days from departure date to arrival date (local), usually 0 or 1. */
  arrivalDayOffset: number;
  /** Full local times with offset, e.g. 2026-09-22T07:25:00+02:00. */
  departureAt: string;
  arrivalAt: string;
  /** IANA time zones of the departure and arrival airports. */
  departureTimeZone: string;
  arrivalTimeZone: string;
  durationMinutes: number;
  classCabin: CabinClass;
  pricePerSeatZar: number;
  bbeeLevel?: BeeLevel;
  seatsAvailable: number;
  /** Seats this offer is priced for. */
  passengers: number;
  /** pricePerSeatZar × passengers. */
  totalForPaxZar: number;
  aircraft?: string;
  co2Kg?: number;
  onTimePct?: number;
  /** 0 for a direct flight; 1 when it connects. */
  stops?: number;
  /** Where a connecting flight changes planes (IATA city) and for how long. */
  via?: string;
  layoverMinutes?: number;
  /** What the fare includes, so a screen can show it next to the price. */
  baggage?: FareBaggage;
  fareRules?: FareRules;
}

export interface FareBaggage {
  /** Cabin bag allowance per passenger. */
  cabinKg: number;
  /** Checked bags included per passenger (0 = none) and the weight of each. */
  checkedBags: number;
  checkedKgEach?: number;
}

export interface FareRules {
  /** Can the date or time be changed, and for what fee per passenger (0 = free). */
  changeable: boolean;
  changeFeeZar?: number;
  /** Can it be refunded, and what is kept per passenger (0 = full refund). */
  refundable: boolean;
  refundFeeZar?: number;
  /** One line in plain words, e.g. "Changes R 650 · no refund". */
  summary: string;
}

export interface FlightSearchResult {
  /** Ordered by preference: B-BBEE level, then price. */
  offers: FlightOffer[];
}

export interface HotelSearchQuery {
  /** IATA city code or a city name the provider can resolve. */
  city: string;
  /** Check-in and check-out dates, YYYY-MM-DD; check-out is after check-in. */
  checkIn: string;
  checkOut: string;
  rooms: number;
}

export interface HotelOffer extends SupplierQuoteInfo {
  name: string;
  area: string;
  city: string;
  perNightZar: number;
  bbeeLevel?: BeeLevel;
  rating: number;
  eskomBackup: boolean;
  walkingMinutesToHub: number;
  distanceToOfficeKm?: number;
  reviewsCount?: number;
  withinPolicy: boolean;
  /** perNightZar × nights × rooms. */
  totalForStayZar: number;
  /** Nights between checkIn and checkOut. */
  nights: number;
  rooms: number;
  checkIn: string;
  checkOut: string;
  /** IANA time zone of the hotel's city. */
  timeZone: string;
}

export interface HotelSearchResult {
  /** Ordered by preference: B-BBEE level, then price. */
  offers: HotelOffer[];
}

/* ------------------------------------------------------------------ */
/* Reservation                                                         */
/* ------------------------------------------------------------------ */

export type ReservableKind = BookingLeg["kind"];

export interface ReservationRequest {
  tripId: string;
  /** Position of the leg in the trip cart. */
  legIndex: number;
  kind: ReservableKind;
  vendor: string;
  /** Cart amount for this leg (all travellers), in ZAR. */
  amountZar: number;
  /** Offer chosen at search time, when the supplier issued one. */
  offerId?: string;
  travellerIds: string[];
  /**
   * Passenger identity for a real supplier, read through lib/profile
   * bookingIdentityFor (audited). Only for the request: a provider must not
   * echo it back, and callers never store it. The demo provider ignores it.
   */
  identities?: ReadonlyArray<BookingIdentity>;
  /** Same key for a retried request of the same reservation. */
  idempotencyKey: string;
}

export interface BookingIdentity {
  travellerId: string;
  givenNames: string;
  surname: string;
  nationality: string | null;
  dateOfBirth: string;
  document: { type: string; country: string; expiresOn: string; number: string };
}

export interface ReservationResult {
  /** User-facing reference: PNR, confirmation number or voucher code. */
  reference: string;
  /** "held" = provisional, must be paid before it lapses; "confirmed" = ticketed/guaranteed. */
  status: "held" | "confirmed";
  /** ISO timestamp when a held reservation lapses. */
  holdExpiresAt?: string;
  /** Supplier's own order identifier, if different from `reference`. */
  supplierOrderId?: string;
  /** Price the supplier actually reserved at, if it reports one. */
  price?: Money;
}

export interface CancellationRequest {
  tripId: string;
  kind: ReservableKind;
  /** Reference returned by `reserve`. */
  reference: string;
  supplierOrderId?: string;
  idempotencyKey: string;
}

export interface CancellationResult {
  reference: string;
  /** "pending" when the supplier processes cancellations asynchronously. */
  status: "cancelled" | "pending";
  cancelledAt?: string;
  refund?: Money;
}

/**
 * Read-only inventory search. Separate from reservation so search can come
 * from one source (e.g. an open data feed) while booking stays with another.
 */
export interface InventoryProvider {
  /** Short identifier, e.g. "demo". */
  readonly id: string;
  searchFlights(query: FlightSearchQuery): Promise<FlightSearchResult>;
  searchHotels(query: HotelSearchQuery): Promise<HotelSearchResult>;
  /**
   * The offer a previous search issued under `offerId`, as quoted then
   * (including its original quotedAt / quoteExpiresAt); undefined if this
   * provider never issued it. Callers check expiry themselves.
   */
  getOffer(offerId: string): Promise<OfferLookup | undefined>;
  /**
   * Every offer of the search that issued `offerId`, as quoted then, in the
   * provider's order; undefined if unknown. Optional: used to show the
   * cheapest in-policy alternative on the approval page.
   */
  searchOf?(offerId: string): Promise<OfferLookup[] | undefined>;
}

export type OfferLookup = { kind: "flight"; offer: FlightOffer } | { kind: "hotel"; offer: HotelOffer };

/** Holds, confirms and cancels cart legs with a supplier. */
export interface ReservationProvider {
  readonly id: string;
  /** Nominal lifetime of a hold in milliseconds, when the provider has a fixed one. */
  readonly holdTtlMs?: number;
  reserve(request: ReservationRequest): Promise<ReservationResult>;
  cancel(request: CancellationRequest): Promise<CancellationResult>;
}

/* ------------------------------------------------------------------ */
/* Payment                                                             */
/* ------------------------------------------------------------------ */

export interface PaymentRequest {
  tripId: string;
  amount: Money;
  /** Same key for a retried request of the same charge. */
  idempotencyKey: string;
  description?: string;
}

export type PaymentStatus = "settled" | "pending" | "failed";

export interface PaymentResult {
  /** User-facing payment reference. */
  reference: string;
  status: PaymentStatus;
  amount: Money;
  settledAt?: string;
  cardLast4?: string;
  /** Processor's own transaction identifier, if different from `reference`. */
  providerTransactionId?: string;
  failureReason?: string;
}

export interface RefundRequest {
  tripId: string;
  /** Positive amount to return to the card. */
  amount: Money;
  /** Reference of the charge being refunded. */
  originalReference: string;
  /** Same key for a retried request of the same refund. */
  idempotencyKey: string;
  description?: string;
}

export interface PaymentProvider {
  readonly id: string;
  charge(request: PaymentRequest): Promise<PaymentResult>;
  /** Return money to the card of an earlier charge (change / cancellation requests). */
  refund(request: RefundRequest): Promise<PaymentResult>;
  /** Look up a previous charge by its reference; undefined if unknown. */
  getPayment(reference: string): Promise<PaymentResult | undefined>;
}

/* ------------------------------------------------------------------ */
/* Receipt reading (round 11 Y4)                                        */
/* ------------------------------------------------------------------ */

/** The receipt entry fields a reader may fill in. Everything else is typed. */
export type ReadableReceiptField = "vendor" | "date" | "amount" | "currency" | "vatZar" | "invoiceKind";

/** One value read from a document, with the reader's confidence from 0 (a guess) to 1 (certain). */
export interface ReadValue<T> {
  value: T;
  confidence: number;
}

export interface ReceiptReadFields {
  /** Supplier name as printed. */
  vendor?: ReadValue<string>;
  /** Invoice date, YYYY-MM-DD. */
  date?: ReadValue<string>;
  /** Total charged, in `currency`. */
  amount?: ReadValue<number>;
  /** ISO 4217 code. */
  currency?: ReadValue<string>;
  /** VAT shown on the document, in rand (South African receipts only). */
  vatZar?: ReadValue<number>;
  /** Tax invoice type: full, abridged, or not a tax invoice. */
  invoiceKind?: ReadValue<"full" | "abridged" | "none">;
}

export interface ReceiptReadInput {
  bytes: Uint8Array;
  contentType: string;
  /** SHA-256 of the bytes, hex. */
  sha256: string;
  name?: string;
  orgId: string;
}

export interface ReceiptReading {
  /** Which reader produced this, e.g. "local-none". */
  reader: string;
  fields: ReceiptReadFields;
  /** A sentence for the person entering the receipt. */
  note: string;
}

/**
 * Reads a receipt document and suggests entry fields. It only suggests:
 * nothing is saved until the person submits the entry form, and the person
 * can change every value. Implementations must not keep the document.
 */
export interface ReceiptReader {
  readonly name: string;
  read(input: ReceiptReadInput): Promise<ReceiptReading>;
}
