/**
 * South African VAT rules for travel spend.
 *
 * Every amount in Safiri (`amountZar` on cart legs and receipts) is the price
 * the traveller pays, VAT included. VAT is therefore extracted from that
 * price with the "tax fraction" rate / (100 + rate), e.g. 15/115, never added
 * on top of it. Totals do not change when a rule changes; only the VAT share
 * of each amount does.
 *
 * `vatZar` means South African VAT contained in the price (output tax the
 * supplier charged). Whether the company may deduct it as input tax is a
 * separate question, recorded per rule in `inputTaxDeductible`.
 *
 * Rules are data. Each row names its legal basis. Rows marked
 * "pending-finance" are a provisional treatment awaiting confirmation by
 * finance / a tax adviser; change the row, not the callers.
 *
 * Sources: Value-Added Tax Act 89 of 1991 (as amended), s7(1)(a) standard
 * rate, s11(2)(a) zero-rating of international passenger transport, s12(g)
 * exemption of fare-paying passenger transport by road or rail, s17(2)(a)
 * denial of input tax on "entertainment" (defined in s1 to include food,
 * beverages and accommodation); SARS VAT 404 Guide for Vendors. The 15%
 * rate has applied since 1 April 2018; the increase to 15.5% proposed in the
 * 2025 Budget was withdrawn before it took effect.
 */

import { resolveCity } from "../agents/inventory-gen";

/** Standard rate, VAT Act s7(1)(a). */
export const ZA_VAT_STANDARD_RATE = 0.15;

export type VatTreatment = "standard" | "zero-rated" | "exempt" | "out-of-scope";

export type VatCategory =
  | "air-domestic"
  | "air-international"
  | "accommodation-domestic"
  | "accommodation-foreign"
  | "ground-passenger-domestic"
  | "ground-car-hire-domestic"
  | "ground-foreign"
  | "visa-fee"
  | "meals-domestic"
  | "other-domestic"
  | "foreign-expense"
  | "unclassified";

export interface VatRule {
  category: VatCategory;
  /** Rate applied to the VAT-exclusive value; 0 when no SA VAT is charged. */
  rate: number;
  treatment: VatTreatment;
  /** Whether the VAT contained in the price can be claimed as input tax. */
  inputTaxDeductible: "yes" | "no" | "pending-finance";
  /** "confirmed" = settled law for this category; "pending-finance" = provisional. */
  status: "confirmed" | "pending-finance";
  legalBasis: string;
  note?: string;
}

const rule = (r: VatRule): VatRule => r;

/** The rule table. Edit here; callers only look rules up. */
export const VAT_RULES: Readonly<Record<VatCategory, VatRule>> = {
  "air-domestic": rule({
    category: "air-domestic", rate: ZA_VAT_STANDARD_RATE, treatment: "standard",
    inputTaxDeductible: "yes", status: "confirmed",
    legalBasis: "VAT Act s7(1)(a): domestic air passenger transport is a standard-rated supply.",
    note: "Airport charges and levies inside the fare are treated as part of the VAT-inclusive price; a supplier tax breakdown would replace this when available.",
  }),
  "air-international": rule({
    category: "air-international", rate: 0, treatment: "zero-rated",
    inputTaxDeductible: "yes", status: "confirmed",
    legalBasis: "VAT Act s11(2)(a): international passenger transport by air is zero-rated.",
    note: "A domestic connection booked as part of one international journey is also covered by s11(2)(a); separately ticketed domestic legs are not. The demo has no such itineraries — pending finance confirmation when real ticketing arrives.",
  }),
  "accommodation-domestic": rule({
    category: "accommodation-domestic", rate: ZA_VAT_STANDARD_RATE, treatment: "standard",
    inputTaxDeductible: "pending-finance", status: "confirmed",
    legalBasis: "VAT Act s1 'commercial accommodation' and s7(1)(a): standard-rated.",
    note: "VAT is charged, but s17(2)(a) treats accommodation as 'entertainment'; whether the company may deduct it for business travel is pending finance confirmation.",
  }),
  "accommodation-foreign": rule({
    category: "accommodation-foreign", rate: 0, treatment: "out-of-scope",
    inputTaxDeductible: "no", status: "confirmed",
    legalBasis: "Supply made and consumed outside the Republic; no SA VAT (VAT Act s7(1)(a) applies to supplies in the Republic).",
    note: "Any foreign VAT/GST in the price is not recoverable from SARS and is not tracked.",
  }),
  "ground-passenger-domestic": rule({
    category: "ground-passenger-domestic", rate: 0, treatment: "exempt",
    inputTaxDeductible: "no", status: "pending-finance",
    legalBasis: "VAT Act s12(g): transport of fare-paying passengers by road or railway is exempt.",
    note: "Provisional. Taxi, e-hailing (Bolt/Uber), shuttle, bus and rail are treated as exempt. E-hailing platform service fees may carry standard-rated VAT on the supplier's invoice; pending finance confirmation.",
  }),
  "ground-car-hire-domestic": rule({
    category: "ground-car-hire-domestic", rate: ZA_VAT_STANDARD_RATE, treatment: "standard",
    inputTaxDeductible: "pending-finance", status: "confirmed",
    legalBasis: "VAT Act s7(1)(a): car rental is standard-rated.",
    note: "s17(2)(c) may deny input tax on motor car rental; pending finance confirmation.",
  }),
  "ground-foreign": rule({
    category: "ground-foreign", rate: 0, treatment: "out-of-scope",
    inputTaxDeductible: "no", status: "confirmed",
    legalBasis: "Supply made outside the Republic; no SA VAT.",
  }),
  "visa-fee": rule({
    category: "visa-fee", rate: 0, treatment: "out-of-scope",
    inputTaxDeductible: "no", status: "pending-finance",
    legalBasis: "Government visa fees are not a supply by a vendor; no VAT.",
    note: "A visa agent's own service fee would be standard-rated; the demo has no such fee. Pending finance confirmation.",
  }),
  "meals-domestic": rule({
    category: "meals-domestic", rate: ZA_VAT_STANDARD_RATE, treatment: "standard",
    inputTaxDeductible: "pending-finance", status: "confirmed",
    legalBasis: "VAT Act s7(1)(a): restaurant meals are standard-rated.",
    note: "s17(2)(a) denies input tax on entertainment (food and beverages); deductibility for travelling staff is pending finance confirmation.",
  }),
  "other-domestic": rule({
    category: "other-domestic", rate: ZA_VAT_STANDARD_RATE, treatment: "standard",
    inputTaxDeductible: "yes", status: "pending-finance",
    legalBasis: "VAT Act s7(1)(a): default standard rate for other local purchases.",
    note: "Zero-rated foodstuffs (s11(1)(j)) and other special items are not distinguished; pending finance confirmation.",
  }),
  "foreign-expense": rule({
    category: "foreign-expense", rate: 0, treatment: "out-of-scope",
    inputTaxDeductible: "no", status: "confirmed",
    legalBasis: "Supply made outside the Republic; no SA VAT.",
  }),
  unclassified: rule({
    category: "unclassified", rate: 0, treatment: "out-of-scope",
    inputTaxDeductible: "no", status: "pending-finance",
    legalBasis: "Location or type unknown; no VAT is assumed until classified.",
  }),
};

/** VAT contained in a VAT-inclusive amount, rounded to cents. */
export function vatIncluded(amountInclZar: number, rate: number): number {
  if (!Number.isFinite(amountInclZar) || amountInclZar <= 0 || rate <= 0) return 0;
  return Math.round((amountInclZar * rate * 100) / (1 + rate)) / 100;
}

/** Sum money values in cents so repeated additions do not drift. */
export function sumZar(values: Iterable<number>): number {
  let cents = 0;
  for (const value of values) cents += Math.round(value * 100);
  return cents / 100;
}

/** ISO 3166 country of an airport/city code or name, when the directory knows it. */
export function countryOf(place: unknown): string | undefined {
  if (typeof place !== "string" || !place.trim()) return undefined;
  return resolveCity(place)?.country;
}

export interface VatResult {
  category: VatCategory;
  rate: number;
  vatZar: number;
  status: VatRule["status"];
}

function result(category: VatCategory, amountZar: number): VatResult {
  const r = VAT_RULES[category];
  return { category, rate: r.rate, vatZar: vatIncluded(amountZar, r.rate), status: r.status };
}

/** Where a cart leg takes place, when its own metadata does not say. */
export interface VatContext {
  /** Trip destination (city name or code). */
  destination?: string;
  /** Trip origin (city name or code). */
  origin?: string;
}

interface LegLike {
  kind: string;
  amountZar: number;
  metadata?: Record<string, unknown>;
}

const RENTAL = /\b(?:car hire|car rental|rent-?a-?car|avis|hertz|europcar|budget rent|tempest|first car rental|bidvest car)\b/i;

/** Classify one cart leg. Exported for tests and for finance review screens. */
export function classifyBookingLeg(leg: LegLike & { vendor?: string }, ctx: VatContext = {}): VatCategory {
  const meta = leg.metadata ?? {};
  switch (leg.kind) {
    case "flight": {
      const segments = Array.isArray(meta.segments) ? (meta.segments as Array<Record<string, unknown>>) : [meta];
      const points = segments.flatMap((s) => [s.from, s.to]).filter((p) => typeof p === "string" && p);
      const places = points.length ? points : [ctx.origin, ctx.destination];
      const countries = places.map(countryOf);
      if (countries.some((c) => c === undefined)) return "unclassified";
      return countries.every((c) => c === "ZA") ? "air-domestic" : "air-international";
    }
    case "hotel": {
      const country = countryOf(meta.city) ?? countryOf(ctx.destination);
      if (!country) return "unclassified";
      return country === "ZA" ? "accommodation-domestic" : "accommodation-foreign";
    }
    case "ground": {
      const country = countryOf(meta.city) ?? countryOf(ctx.destination);
      if (!country) return "unclassified";
      if (country !== "ZA") return "ground-foreign";
      return RENTAL.test(`${leg.vendor ?? ""} ${String(meta.type ?? "")}`) ? "ground-car-hire-domestic" : "ground-passenger-domestic";
    }
    case "visa":
      return "visa-fee";
    case "meal": {
      const country = countryOf(meta.city) ?? countryOf(ctx.destination);
      if (!country) return "unclassified";
      return country === "ZA" ? "meals-domestic" : "foreign-expense";
    }
    default:
      return "unclassified";
  }
}

/** VAT contained in one cart leg's VAT-inclusive amount. */
export function vatForBookingLeg(leg: LegLike & { vendor?: string }, ctx: VatContext = {}): VatResult {
  return result(classifyBookingLeg(leg, ctx), leg.amountZar);
}

export type ReceiptCategory = "flight" | "hotel" | "ground" | "meals" | "other";

/**
 * VAT contained in a receipt. Receipts carry no route, so the caller states
 * whether the expense was incurred in South Africa (and, for flights,
 * whether the flight was domestic).
 */
export function vatForReceipt(category: ReceiptCategory, amountZar: number, where: { domestic: boolean; vendor?: string }): VatResult {
  if (!where.domestic) return result(category === "flight" ? "air-international" : "foreign-expense", amountZar);
  const byCategory: Record<ReceiptCategory, VatCategory> = {
    flight: "air-domestic",
    hotel: "accommodation-domestic",
    ground: RENTAL.test(where.vendor ?? "") ? "ground-car-hire-domestic" : "ground-passenger-domestic",
    meals: "meals-domestic",
    other: "other-domestic",
  };
  return result(byCategory[category], amountZar);
}
