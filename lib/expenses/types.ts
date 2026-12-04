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
  /** Travellers on that booking (for per-traveller shares); absent without one. */
  sourceTravellerCount?: number;
  /** Allowance lines of the claim (per diem, mileage); claimReceipts holds only receipts. */
  allowances?: Receipt[];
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
  /** "receipts" (default): skipped for allowance lines. "all": also checks per diem and mileage. */
  appliesTo?: "receipts" | "all";
  evaluate(receipt: Receipt, ctx: RuleContext, params: Record<string, unknown>): Omit<RuleHit, "ruleId" | "title" | "severity" | "action"> | null;
}

/** Merchant name: the part before " · " in a vendor line, normalised. */
export function merchantOf(vendor: string): string {
  return vendor.split(" · ")[0].trim().toLowerCase().replace(/\s+/g, " ");
}

export const randText = (amount: number) => `R ${amount.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ------------------------------------------------------------------ */
/* Allowances (per diem and mileage): organisation settings and lines   */
/* ------------------------------------------------------------------ */

/** A daily subsistence rate valid from a date until the next entry. */
export interface PerDiemRate { effectiveFrom: string; amountZarPerDay: number; note?: string }
/** A rate per kilometre valid from a date until the next entry. */
export interface MileageRate { effectiveFrom: string; ratePerKmZar: number; note?: string }

/**
 * Organisation allowance rates, maintained by an administrator. No rate is
 * shipped: Safiri does not know the organisation's policy or the current
 * SARS tables, so these are empty until an administrator enters them.
 */
export interface AllowanceSettings {
  perDiem: { domestic: PerDiemRate[]; international: PerDiemRate[] };
  mileage: MileageRate[];
  updatedAt?: string;
  updatedBy?: string;
}

/** What an allowance line was computed from (stored on the line). */
export type AllowanceDetails =
  | { kind: "per-diem"; region: "domestic" | "international"; days: Array<{ date: string; rateZar: number; effectiveFrom: string }> }
  | { kind: "mileage"; date: string; distanceKm: number; route: string; vehicle: string; ratePerKmZar: number; effectiveFrom: string };
