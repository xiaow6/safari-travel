import type { ExpenseRule } from "../types";
import { randText } from "../types";

/** A claimed line without a receipt document above the allowed amount. */
export const missingReceipt: ExpenseRule = {
  id: "missing-receipt",
  title: "Missing receipt",
  description: "The line has no receipt document and its amount is above the threshold that needs one.",
  severity: "high",
  action: "request-info",
  defaultEnabled: true,
  params: { minAmountZar: { type: "number", min: 0, max: 1_000_000 } },
  defaults: { minAmountZar: 0 },
  source: "Company expense policy: reimbursement needs documentary proof of the expense.",
  evaluate(receipt, _ctx, params) {
    if (receipt.receiptAttached !== false) return null;
    if (receipt.amountZar <= Number(params.minAmountZar)) return null;
    return { message: `No receipt is attached for ${randText(receipt.amountZar)}; ask for the receipt.` };
  },
};
