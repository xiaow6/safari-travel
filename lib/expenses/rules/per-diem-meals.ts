import type { ExpenseRule } from "../types";
import { dayText, randText } from "../types";

/** A meals receipt on a day the claim already pays a per diem for. */
export const perDiemMeals: ExpenseRule = {
  id: "per-diem-meals",
  title: "Meals on a per-diem day",
  description: "A meals receipt is dated on a day for which the claim also has a per diem (daily subsistence allowance), which normally covers meals.",
  severity: "medium",
  action: "request-info",
  defaultEnabled: true,
  params: {},
  defaults: {},
  source: "Company expense policy: a daily subsistence allowance covers meals and incidentals, so meals are not also claimed for that day unless the policy allows it (for example, hosting a client).",
  evaluate(receipt, ctx) {
    if (receipt.category !== "meals") return null;
    for (const line of ctx.allowances ?? []) {
      if (line.allowance?.kind !== "per-diem" || line.resolution === "personal") continue;
      const day = line.allowance.days.find((candidate) => candidate.date === receipt.date);
      if (day) {
        return { message: `The claim already has a per diem of ${randText(day.rateZar)} for ${dayText(receipt.date)}; meals that day are normally covered by it.` };
      }
    }
    return null;
  },
};
