import type { ExpenseRule } from "../types";

const DAY_MS = 86_400_000;

/** The claim was submitted later than the deadline after the trip ended. */
export const lateSubmission: ExpenseRule = {
  id: "late-submission",
  title: "Submitted late",
  description: "The claim was submitted more than the allowed number of days after the trip ended.",
  severity: "low",
  action: "approve",
  defaultEnabled: true,
  params: { maxDaysAfterTrip: { type: "number", min: 0, max: 3650 } },
  defaults: { maxDaysAfterTrip: 30 },
  source: "Company expense policy: claims are submitted within the organisation's deadline.",
  appliesTo: "all",
  evaluate(_receipt, ctx, params) {
    const end = Date.parse(ctx.trip.endDate || ctx.trip.startDate);
    if (!Number.isFinite(end)) return null;
    const days = Math.floor((ctx.submittedAt.getTime() - end) / DAY_MS);
    const max = Number(params.maxDaysAfterTrip);
    return days > max ? { message: `Submitted ${days} days after the trip ended; the deadline is ${max} days.` } : null;
  },
};
