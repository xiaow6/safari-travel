/**
 * Expense review types. The Receipt and Organization fields that use them
 * are declared in lib/db/schema.ts.
 */
import type { BookingLeg, Receipt, Trip } from "../db/schema";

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

/** Allowed receipt document types (checked by content, lib/expenses/entry.ts). */
export type AllowedContentType = "application/pdf" | "image/jpeg" | "image/png";

/** Stored receipt document metadata. `key` is server-generated and never sent to clients. */
export interface ReceiptFileMeta {
  key: string;
  name: string;
  contentType: AllowedContentType;
  size: number;
  sha256: string;
  uploadedAt: string;
  uploadedBy: string;
}

export interface RuleSetting { enabled: boolean; params: Record<string, unknown> }
export interface ExpenseRulesConfig {
  rules: Record<string, RuleSetting>;
  updatedAt?: string;
  updatedBy?: string;
}

/** Everything a rule may look at. Rules are pure: no store, no clock. */
export interface RuleContext {
  trip: Trip;
  /** All receipts of the same claim, in submission order (includes the one under test). */
  claimReceipts: Receipt[];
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
  evaluate(receipt: Receipt, ctx: RuleContext, params: Record<string, unknown>): Omit<RuleHit, "ruleId" | "title" | "severity" | "action"> | null;
}

/** Merchant name: the part before " · " in a vendor line, normalised. */
export function merchantOf(vendor: string): string {
  return vendor.split(" · ")[0].trim().toLowerCase().replace(/\s+/g, " ");
}

export const randText = (amount: number) => `R ${amount.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
