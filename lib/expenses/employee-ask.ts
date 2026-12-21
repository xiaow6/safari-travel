/**
 * What to ask the employee about a flagged receipt (round 9, O5). The
 * question follows the rule that flagged it: a missing document asks for the
 * document (or why there is none), a tax-invoice problem asks for the
 * invoice details, and only a receipt that may be personal asks "business or
 * personal". Wording follows D5: no rule ids, field names or ISO dates.
 *
 * `answers` lists what the employee can send with POST /api/expenses/respond:
 *   attach          a document ("file" part, PDF / JPEG / PNG)
 *   invoice         supplier VAT number and invoice number (invoice {...})
 *   explain         a message (always possible)
 *   business-or-personal   say whether it was a business expense (message)
 */
import type { RuleHit } from "./types";

export type EmployeeAnswer = "attach" | "invoice" | "explain" | "business-or-personal";
export interface EmployeeAsk { reason: string; question: string; answers: EmployeeAnswer[] }

const ASKS: Record<string, EmployeeAsk> = {
  "missing-receipt": { reason: "No receipt is attached.", question: "Please attach the receipt, or tell us why there isn't one.", answers: ["attach", "explain"] },
  "tax-invoice": { reason: "The tax invoice details are incomplete.", question: "Please add the supplier's VAT number and the invoice number, or attach the full tax invoice.", answers: ["invoice", "attach", "explain"] },
  duplicate: { reason: "It looks like the same charge as another receipt.", question: "Is this a separate charge? If so, tell us what it was for.", answers: ["explain"] },
  "daily-limit": { reason: "It is above the daily limit for this kind of expense.", question: "What was the occasion, and who was there?", answers: ["explain"] },
  "personal-keyword": { reason: "It may be a personal expense.", question: "Was this a business expense?", answers: ["business-or-personal", "explain"] },
  "booking-mismatch": { reason: "It differs from what was booked for the trip.", question: "What changed from the booking?", answers: ["explain", "attach"] },
  "late-submission": { reason: "It was claimed some time after the trip.", question: "Why was it claimed late?", answers: ["explain"] },
  "foreign-currency": { reason: "It was paid in another currency.", question: "Please confirm the rand amount charged, for example from your card statement.", answers: ["attach", "explain"] },
  unmatched: { reason: "It could not be matched to the trip or a card charge.", question: "Please attach proof of payment or tell us what it was for.", answers: ["attach", "explain"] },
  "per-diem-meals": { reason: "Your per diem already covers meals that day.", question: "Was this meal paid on top of the per diem? Tell us why.", answers: ["explain", "business-or-personal"] },
  "weekend-holiday": { reason: "It was on a weekend or public holiday.", question: "What was the business reason?", answers: ["explain"] },
};

const FALLBACK: EmployeeAsk = { reason: "Finance has a question about it.", question: "Please tell finance more about this expense.", answers: ["explain"] };
const SEVERITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * Questions for the receipt's rule hits, most important first; `primary` is
 * the one to show when only one fits. Null when nothing is flagged.
 */
export function employeeAsk(hits: RuleHit[]): { primary: EmployeeAsk; all: EmployeeAsk[] } | null {
  if (!hits.length) return null;
  const ordered = [...hits].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3));
  const all: EmployeeAsk[] = [];
  for (const hit of ordered) {
    const ask = ASKS[hit.ruleId] ?? FALLBACK;
    if (!all.includes(ask)) all.push(ask);
  }
  return { primary: all[0], all };
}
