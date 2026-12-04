import type { BookingLeg, Receipt } from "../../db/schema";
import type { ExpenseRule } from "../types";
import { merchantOf, randText } from "../types";

/**
 * A flight or hotel receipt compared like with like against the booked leg
 * of the same supplier:
 * - the traveller's share is the leg amount divided by the people (flight:
 *   pax) or rooms (hotel) it covers;
 * - a receipt for part of a leg (one flight of a return, or a hotel stay of
 *   several nights) may be less than the share, but not more;
 * - a receipt for the whole leg (one person paid for the group) matches the
 *   leg total.
 * When a receipt cannot be attributed to a leg (another flight number of the
 * same airline, an unknown number of travellers or rooms) the rule does not
 * guess: it stays silent.
 */

type Segment = { flightCode?: unknown; pax?: unknown };
const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
const FLIGHT_CODE = /\b([A-Z0-9]{2}\s?\d{2,4})\b/g;

function flightCodes(vendor: string): string[] {
  return [...vendor.toUpperCase().matchAll(FLIGHT_CODE)].map((match) => match[1].replace(/\s/g, ""));
}

function segmentsOf(leg: BookingLeg): Segment[] {
  const segments = Array.isArray(leg.metadata?.segments) ? leg.metadata.segments as Segment[] : [];
  return segments.length ? segments : [leg.metadata as Segment];
}

interface Attribution { leg: BookingLeg; units: number; unitLabel: string; share: number; partial: boolean; part?: string }

/** How the receipt relates to one leg, or null when it cannot be attributed. */
function attribute(receipt: Receipt, leg: BookingLeg, travellers: number): Attribution | null {
  if (!(leg.amountZar > 0)) return null;
  if (leg.kind === "flight") {
    const segments = segmentsOf(leg);
    const legCodes = segments.map((segment) => String(segment.flightCode ?? "").toUpperCase().replace(/\s/g, "")).filter(Boolean);
    const named = flightCodes(receipt.vendor);
    const matching = named.filter((code) => legCodes.includes(code));
    // Names a flight that is not part of this leg: another booking (e.g. a change fare).
    if (named.length > 0 && legCodes.length > 0 && matching.length === 0) return null;
    const pax = positive(leg.metadata?.pax) ?? positive(segments[0]?.pax) ?? (travellers === 1 ? 1 : null);
    if (!pax) return null;
    const partial = matching.length > 0 && matching.length < legCodes.length;
    return { leg, units: pax, unitLabel: pax === 1 ? "traveller" : "travellers", share: leg.amountZar / pax, partial, ...(partial ? { part: matching.join("/") } : {}) };
  }
  if (leg.kind === "hotel") {
    const rooms = positive(leg.metadata?.rooms) ?? (travellers === 1 ? 1 : null);
    if (!rooms) return null;
    const nights = positive(leg.metadata?.nights) ?? positive(leg.metadata?.extraNights);
    // A receipt may cover some of the nights; without nightly prices only an overclaim is clear.
    return { leg, units: rooms, unitLabel: rooms === 1 ? "room" : "rooms", share: leg.amountZar / rooms, partial: !nights || nights > 1 };
  }
  return null;
}

const within = (amount: number, expected: number, tolerance: number) => expected > 0 && Math.abs(amount - expected) / expected <= tolerance;

export const bookingMismatch: ExpenseRule = {
  id: "booking-mismatch",
  title: "Differs from booking",
  description: "A flight or hotel receipt from a supplier of the trip's booking does not match that traveller's share of the booked leg (or the whole leg, when one person paid for the group). Receipts that cannot be attributed to a leg are not flagged.",
  severity: "high",
  action: "request-info",
  defaultEnabled: true,
  params: { tolerancePct: { type: "number", min: 0, max: 100 } },
  defaults: { tolerancePct: 5 },
  source: "Company expense policy: travel booked through the company is not claimed again, and claimed amounts match the booking.",
  evaluate(receipt, ctx, params) {
    if (receipt.category !== "flight" && receipt.category !== "hotel") return null;
    const tolerance = Number(params.tolerancePct) / 100;
    const travellers = ctx.sourceTravellerCount ?? ctx.trip.travellerIds.length;
    const candidates = ctx.sourceBookings
      .filter((leg) => leg.kind === receipt.category && merchantOf(leg.vendor) === merchantOf(receipt.vendor))
      .map((leg) => attribute(receipt, leg, travellers))
      .filter((found): found is Attribution => found !== null);
    if (candidates.length === 0) return null;
    const amount = receipt.amountZar;
    const fits = (found: Attribution) =>
      within(amount, found.share, tolerance) ||
      within(amount, found.leg.amountZar, tolerance) ||
      (found.partial && amount <= found.share * (1 + tolerance));
    if (candidates.some(fits)) return null;
    const best = candidates[0];
    const what = best.part ? `${best.part}, part of a booked ${best.leg.vendor} leg` : `the booked ${best.leg.vendor} leg`;
    const limit = best.partial ? "at most" : "about";
    return {
      message: `Receipt of ${randText(amount)} for ${what}; one ${best.unitLabel === "rooms" || best.unitLabel === "room" ? "room's" : "traveller's"} share is ${limit} ${randText(best.share)} (${randText(best.leg.amountZar)} for ${best.units} ${best.unitLabel}).`,
    };
  },
};
