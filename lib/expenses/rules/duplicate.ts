import type { ExpenseRule } from "../types";
import { merchantOf, randText } from "../types";

/** Same merchant, same amount, same day as an earlier line of the claim. */
export const duplicate: ExpenseRule = {
  id: "duplicate",
  title: "Possible duplicate",
  description: "Another line of the claim has the same merchant, amount and date.",
  severity: "high",
  action: "request-info",
  defaultEnabled: true,
  params: {},
  defaults: {},
  source: "Company expense policy: each expense is claimed once.",
  evaluate(receipt, ctx) {
    const index = ctx.claimReceipts.findIndex((candidate) => candidate.id === receipt.id);
    const earlier = ctx.claimReceipts.slice(0, index < 0 ? ctx.claimReceipts.length : index).find((candidate) =>
      candidate.id !== receipt.id && candidate.date === receipt.date && candidate.amountZar === receipt.amountZar &&
      merchantOf(candidate.vendor) === merchantOf(receipt.vendor));
    if (!earlier) return null;
    return { message: `Same merchant, amount (${randText(receipt.amountZar)}) and date as "${earlier.vendor}"; confirm both are separate expenses.` };
  },
};
