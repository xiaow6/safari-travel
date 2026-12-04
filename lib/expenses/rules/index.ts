/**
 * Expense audit rules, first version. Each rule is a pure function of one
 * receipt, its claim and its settings; nothing here reads the store, the
 * clock or a model.
 */
import type { ExpenseRule } from "../types";
import { missingReceipt } from "./missing-receipt";
import { taxInvoice } from "./tax-invoice";
import { duplicate } from "./duplicate";
import { weekendHoliday } from "./weekend-holiday";
import { dailyLimit } from "./daily-limit";
import { personalKeyword } from "./personal-keyword";
import { bookingMismatch } from "./booking-mismatch";
import { lateSubmission } from "./late-submission";
import { foreignCurrency } from "./foreign-currency";
import { unmatched } from "./unmatched";
import { perDiemMeals } from "./per-diem-meals";

export const RULES_VERSION = "expense-rules-v2";

export const EXPENSE_RULES: readonly ExpenseRule[] = [
  missingReceipt, taxInvoice, duplicate, weekendHoliday, dailyLimit,
  personalKeyword, bookingMismatch, lateSubmission, foreignCurrency, unmatched, perDiemMeals,
];

export const ruleById = (id: string) => EXPENSE_RULES.find((rule) => rule.id === id);

export {
  missingReceipt, taxInvoice, duplicate, weekendHoliday, dailyLimit,
  personalKeyword, bookingMismatch, lateSubmission, foreignCurrency, unmatched, perDiemMeals,
};
