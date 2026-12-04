import type { ExpenseRule } from "../types";

export const DEFAULT_PERSONAL_KEYWORDS = [
  "groceries", "grocery", "snacks", "snack", "liquor", "alcohol", "wine", "beer", "minibar", "spa", "salon",
  "cigarettes", "tobacco", "gym", "cinema", "movie", "toiletries", "gift", "personal",
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Merchant or description contains a word that usually means personal spend. */
export const personalKeyword: ExpenseRule = {
  id: "personal-keyword",
  title: "Looks personal",
  description: "The merchant or description contains a whole word that usually indicates personal spending.",
  severity: "medium",
  action: "reject",
  defaultEnabled: true,
  params: { keywords: { type: "strings", maxItems: 100, maxLength: 40 } },
  defaults: { keywords: DEFAULT_PERSONAL_KEYWORDS },
  source: "Company expense policy: personal spending is not reimbursable.",
  evaluate(receipt, _ctx, params) {
    const text = `${receipt.vendor} ${receipt.description ?? ""}`;
    const words = (params.keywords as string[]).filter((word) => new RegExp(`\\b${escape(word)}\\b`, "i").test(text));
    return words.length ? { message: `"${receipt.vendor}" mentions ${words.map((word) => `"${word}"`).join(", ")}; usually personal.` } : null;
  },
};
