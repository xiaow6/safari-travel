import type { ExpenseRule } from "../types";

/** Receipt matching found nothing (card transaction or calendar event) to pair it with. */
export const unmatched: ExpenseRule = {
  id: "unmatched",
  title: "Not matched",
  description: "Receipt matching could not pair this receipt with a card transaction or a calendar event.",
  severity: "medium",
  action: "request-info",
  defaultEnabled: true,
  params: {},
  defaults: {},
  source: "Receipt matching result (match stage).",
  evaluate(receipt) {
    const matched = receipt.review?.matchStatus ?? receipt.status;
    return matched === "flag" ? { message: "No matching card transaction or calendar event; confirm the business purpose." } : null;
  },
};
