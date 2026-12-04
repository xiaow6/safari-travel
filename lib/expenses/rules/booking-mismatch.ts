import type { ExpenseRule } from "../types";
import { merchantOf, randText } from "../types";

/** A flight or hotel receipt from a supplier the trip was booked with, for a different amount. */
export const bookingMismatch: ExpenseRule = {
  id: "booking-mismatch",
  title: "Differs from booking",
  description: "A flight or hotel receipt names a supplier of the trip's booking but the amount differs from the booked amount.",
  severity: "high",
  action: "request-info",
  defaultEnabled: true,
  params: { tolerancePct: { type: "number", min: 0, max: 100 } },
  defaults: { tolerancePct: 5 },
  source: "Company expense policy: travel booked through the company is not claimed again, and claimed amounts match the booking.",
  evaluate(receipt, ctx, params) {
    if (receipt.category !== "flight" && receipt.category !== "hotel") return null;
    const booked = ctx.sourceBookings.filter((leg) => leg.kind === receipt.category && merchantOf(leg.vendor) === merchantOf(receipt.vendor));
    if (booked.length === 0) return null;
    const bookedTotal = booked.reduce((sum, leg) => sum + leg.amountZar, 0);
    const tolerance = Number(params.tolerancePct) / 100;
    if (bookedTotal > 0 && Math.abs(receipt.amountZar - bookedTotal) / bookedTotal <= tolerance) return null;
    return { message: `Receipt of ${randText(receipt.amountZar)} from ${booked[0].vendor}, but the booking with that supplier was ${randText(bookedTotal)}.` };
  },
};
