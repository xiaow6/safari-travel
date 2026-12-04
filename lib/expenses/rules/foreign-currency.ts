import type { ExpenseRule } from "../types";

/** The original document is not in rand. */
export const foreignCurrency: ExpenseRule = {
  id: "foreign-currency",
  title: "Not in ZAR",
  description: "The receipt's original currency is not ZAR; the conversion needs evidence (card statement or rate used).",
  severity: "medium",
  action: "request-info",
  defaultEnabled: true,
  params: {},
  defaults: {},
  source: "Company expense policy: foreign-currency claims show the rate or the card statement amount in ZAR.",
  evaluate(receipt) {
    const currency = (receipt.currency ?? "ZAR").toUpperCase();
    return currency === "ZAR" ? null : { message: `The receipt is in ${currency}; confirm the rand amount with the card statement or the rate used.` };
  },
};
