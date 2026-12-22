import type { ExpenseRule } from "../types";
import { dayText, randText } from "../types";

/** Meals above the daily standard, or a hotel receipt above the nightly standard. */
export const dailyLimit: ExpenseRule = {
  id: "daily-limit",
  title: "Above daily standard",
  description: "Meals on one day add up to more than the daily standard, or a hotel receipt is above the nightly standard.",
  severity: "medium",
  action: "request-info",
  defaultEnabled: true,
  params: { mealsPerDayZar: { type: "number", min: 0, max: 1_000_000 }, hotelPerNightZar: { type: "number", min: 0, max: 1_000_000 } },
  defaults: { mealsPerDayZar: 1500, hotelPerNightZar: 3500 },
  source: "Company travel policy (organisation-set standards; the default limits are starting values for the administrator to set).",
  evaluate(receipt, ctx, params) {
    if (receipt.category === "meals") {
      const limit = Number(params.mealsPerDayZar);
      const dayTotal = ctx.claimReceipts
        .filter((candidate) => candidate.category === "meals" && candidate.date === receipt.date && candidate.resolution !== "personal")
        .reduce((sum, candidate) => sum + candidate.amountZar, 0);
      return dayTotal > limit ? { message: `Meals on ${dayText(receipt.date)} total ${randText(dayTotal)}, above the ${randText(limit)} daily standard.` } : null;
    }
    if (receipt.category === "hotel") {
      const limit = Number(params.hotelPerNightZar);
      return receipt.amountZar > limit ? { message: `Hotel receipt of ${randText(receipt.amountZar)} is above the ${randText(limit)} nightly standard.` } : null;
    }
    return null;
  },
};
