/**
 * Expense review types. Receipts and organisations are stored as whole JSON
 * documents, so these optional fields ride on the existing Receipt and
 * Organization records without a schema change (see the report: lib/db
 * should adopt them as declared optional fields).
 */
import type { BookingLeg, Organization, Receipt, Trip } from "../db/schema";

export type Severity = "high" | "medium" | "low";
export type SuggestedAction = "approve" | "reject" | "request-info";

/** Tax-invoice particulars captured from the supplier document. */
export interface InvoiceDetails {
  kind?: "full" | "abridged" | "none";
  supplierVatNumber?: string | null;
  invoiceNumber?: string | null;
  recipientName?: string | null;
  recipientVatNumber?: string | null;
  /** Demonstration data, not a supplier document. */
  sample?: boolean;
}

export interface RuleHit {
  ruleId: string;
  title: string;
  severity: Severity;
  action: SuggestedAction;
  message: string;
}

export type ReviewState = "pending" | "awaiting-employee" | "auto-approved" | "approved" | "rejected";

export interface ReceiptReview {
  state: ReviewState;
  hits: RuleHit[];
  /** Strongest suggestion of the hits; "approve" when nothing matched. */
  suggestedAction: SuggestedAction;
  /** Why an item passed automatically, or which rules were evaluated. */
  basis: string;
  rulesEvaluated: string[];
  /** Receipt status from matching, before the queue marked it. */
  matchStatus: Receipt["status"];
  infoRequest?: { message: string; requestedBy: string; at: string; response?: { message: string; by: string; at: string } };
  decision?: { action: "approve" | "reject"; by: string; note?: string; decidedAt: string; vatClaimed: boolean };
  history: Array<{ action: string; by: string; note?: string; at: string }>;
}

export type ExpenseReceipt = Receipt & {
  /** ISO 4217 code of the original document; ZAR when absent. */
  currency?: string;
  /** False when the line has no receipt document (e.g. a card feed line). Absent means attached. */
  receiptAttached?: boolean;
  description?: string;
  invoice?: InvoiceDetails;
  review?: ReceiptReview;
};

export interface RuleSetting { enabled: boolean; params: Record<string, unknown> }
export interface ExpenseRulesConfig {
  rules: Record<string, RuleSetting>;
  updatedAt?: string;
  updatedBy?: string;
}
export type OrgWithExpenseRules = Organization & { expenseRules?: ExpenseRulesConfig };

/** Everything a rule may look at. Rules are pure: no store, no clock. */
export interface RuleContext {
  trip: Trip;
  /** All receipts of the same claim, in submission order (includes the one under test). */
  claimReceipts: ExpenseReceipt[];
  /** Bookings of the trip this claim reconciles, when there is one. */
  sourceBookings: BookingLeg[];
  /** When the claim was submitted (the demonstration business date in demo mode). */
  submittedAt: Date;
}

export type ParamSpec =
  | { type: "number"; min: number; max: number }
  | { type: "boolean" }
  | { type: "strings"; maxItems: number; maxLength: number };

export interface ExpenseRule {
  id: string;
  title: string;
  description: string;
  severity: Severity;
  action: SuggestedAction;
  defaultEnabled: boolean;
  params: Record<string, ParamSpec>;
  defaults: Record<string, unknown>;
  /** Legal or policy basis, and anything finance still has to confirm. */
  source: string;
  needsFinanceConfirmation?: string;
  evaluate(receipt: ExpenseReceipt, ctx: RuleContext, params: Record<string, unknown>): Omit<RuleHit, "ruleId" | "title" | "severity" | "action"> | null;
}

/** Merchant name: the part before " · " in a vendor line, normalised. */
export function merchantOf(vendor: string): string {
  return vendor.split(" · ")[0].trim().toLowerCase().replace(/\s+/g, " ");
}

export const randText = (amount: number) => `R ${amount.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
