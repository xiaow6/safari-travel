/**
 * Exception-only expense review inside the existing match → resolve stages.
 * Receipts that hit an enabled rule wait for finance ("pending"); finance
 * approves, rejects or asks the employee for more ("awaiting-employee"); the
 * employee's answer puts the item back to pending. Everything else passes
 * automatically with the basis recorded. Suggestions come only from rules.
 *
 * Legacy fields stay meaningful for existing screens: open items carry
 * status "flag"; approved = resolution "business"; rejected = "personal".
 */
import { appendAudit, db, newId } from "../db/store";
import type { Receipt, Trip } from "../db/schema";
import { getDemoNow, getDemoVatBatch, getRuntimeMode } from "../server/config";
import { effectiveRuleSettings } from "./config";
import { EXPENSE_RULES, RULES_VERSION } from "./rules";
import type { InvoiceDetails, ReceiptReview, RuleContext, RuleHit, RuleSetting, SuggestedAction } from "./types";

/** Same as syncExpenseTotal in lib/pipeline/demo.ts: personal receipts are excluded. */
export function syncExpenseTotal(trip: Trip) {
  trip.totalZar = db.state.receipts
    .filter((receipt) => receipt.tripId === trip.id && receipt.resolution !== "personal")
    .reduce((sum, receipt) => sum + receipt.amountZar, 0);
}

export const OPEN_STATES = new Set(["pending", "awaiting-employee"]);
const now = () => new Date().toISOString();

/** Pure: evaluate every enabled rule. */
export function evaluateRules(receipt: Receipt, ctx: RuleContext, settings: Record<string, RuleSetting>): { hits: RuleHit[]; evaluated: string[] } {
  const hits: RuleHit[] = [];
  const evaluated: string[] = [];
  for (const rule of EXPENSE_RULES) {
    const setting = settings[rule.id];
    if (!setting?.enabled) continue;
    evaluated.push(rule.id);
    const found = rule.evaluate(receipt, ctx, setting.params);
    if (found) hits.push({ ruleId: rule.id, title: rule.title, severity: rule.severity, action: rule.action, ...found });
  }
  return { hits, evaluated };
}

/** Pure: reject beats request-info beats approve. */
export function suggestionFor(hits: RuleHit[]): SuggestedAction {
  if (hits.some((hit) => hit.action === "reject")) return "reject";
  if (hits.some((hit) => hit.action === "request-info")) return "request-info";
  return "approve";
}

export const claimReceipts = (tripId: string) => db.state.receipts.filter((receipt) => receipt.tripId === tripId);

function claimContext(trip: Trip): RuleContext {
  const source = trip.sourceTripId ? db.state.trips.find((candidate) => candidate.id === trip.sourceTripId) : undefined;
  const created = Date.parse(trip.createdAt);
  const submittedAt = getRuntimeMode().mode === "demo" ? getDemoNow() : new Date(Number.isFinite(created) ? created : Date.now());
  return { trip, claimReceipts: claimReceipts(trip.id), sourceBookings: source?.bookings ?? [], submittedAt };
}

function addVatClaim(trip: Trip, receipt: Receipt) {
  if (!(receipt.vatZar > 0) || db.state.vatInvoices.some((invoice) => invoice.receiptId === receipt.id)) return;
  db.state.vatInvoices.push({
    id: newId("VAT"),
    tripId: trip.id,
    receiptId: receipt.id,
    amountZar: receipt.amountZar,
    vatZar: receipt.vatZar,
    sarsValid: receipt.vatZar >= 10 && receipt.amountZar >= 50,
    batchId: getRuntimeMode().mode === "demo"
      ? getDemoVatBatch()
      : `Q${Math.floor(new Date().getUTCMonth() / 3) + 1}-${new Date().getUTCFullYear()}`,
  });
}

export const dropVatClaim = (receipt: Receipt) => {
  db.state.vatInvoices = db.state.vatInvoices.filter((invoice) => invoice.receiptId !== receipt.id);
};

/**
 * Screen every not-yet-screened receipt of an expense claim. Must run inside
 * db.tx. Auto-passed items keep their status and get their VAT claim; items
 * with hits wait in the queue without a VAT claim.
 */
export function screenClaim(trip: Trip, actorId: string): { pending: string[]; autoApproved: string[] } {
  const ctx = claimContext(trip);
  const settings = effectiveRuleSettings(trip.orgId);
  const pending: string[] = [];
  const autoApproved: string[] = [];
  for (const receipt of ctx.claimReceipts) {
    if (receipt.review) continue;
    const { hits, evaluated } = evaluateRules(receipt, ctx, settings);
    const review: ReceiptReview = {
      state: hits.length ? "pending" : "auto-approved",
      hits,
      suggestedAction: suggestionFor(hits),
      basis: hits.length
        ? `${hits.length} rule${hits.length === 1 ? "" : "s"} matched: ${hits.map((hit) => hit.ruleId).join(", ")}.`
        : `Passed automatically: none of the ${evaluated.length} enabled rules (${RULES_VERSION}) matched.`,
      rulesEvaluated: evaluated,
      matchStatus: receipt.status,
      history: [{ action: hits.length ? "screened:pending" : "screened:auto-approved", by: actorId, at: now() }],
    };
    receipt.review = review;
    if (hits.length) {
      receipt.status = "flag";
      dropVatClaim(receipt);
      pending.push(receipt.id);
    } else {
      addVatClaim(trip, receipt);
      autoApproved.push(receipt.id);
    }
  }
  if (pending.length || autoApproved.length) {
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "ai", action: "expense:screened", subjectKind: "trip", subjectId: trip.id,
      payload: { rulesVersion: RULES_VERSION, pending, autoApproved: autoApproved.length },
    });
  }
  return { pending, autoApproved };
}

export class QueueError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409, readonly code: string) { super(message); this.name = "QueueError"; }
}

const tripOf = (receipt: Receipt) => {
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  if (!trip) throw new QueueError("receipt not found", 404, "not_found");
  return trip;
};

function stateOf(receipt: Receipt) {
  // Receipts saved before review existed count as pending when flagged.
  return receipt.review?.state ?? (receipt.resolution ? (receipt.resolution === "business" ? "approved" : "rejected") : receipt.status === "flag" ? "pending" : "auto-approved");
}

function ensureReview(receipt: Receipt): ReceiptReview {
  receipt.review ??= {
    state: stateOf(receipt), hits: [], suggestedAction: "approve", basis: "Saved before expense rules existed.",
    rulesEvaluated: [], matchStatus: receipt.status, history: [],
  };
  return receipt.review;
}

/**
 * Finance decision. Must run inside db.tx. `override` lets the older
 * business/personal route change an item that is not open (as it always could).
 */
export function decideReceipt(receipt: Receipt, action: "approve" | "reject", by: string, opts: { note?: string; override?: boolean } = {}) {
  const trip = tripOf(receipt);
  const review = ensureReview(receipt);
  if (!opts.override && !OPEN_STATES.has(review.state)) {
    throw new QueueError(`This receipt is not waiting for a decision (it is ${review.state}).`, 409, "not_open");
  }
  const vatBlocked = review.hits.some((hit) => hit.ruleId === "tax-invoice");
  receipt.status = "matched";
  receipt.resolution = action === "approve" ? "business" : "personal";
  if (action === "approve" && !vatBlocked) addVatClaim(trip, receipt);
  else dropVatClaim(receipt);
  review.state = action === "approve" ? "approved" : "rejected";
  review.decision = { action, by, ...(opts.note ? { note: opts.note } : {}), decidedAt: now(), vatClaimed: action === "approve" && !vatBlocked && receipt.vatZar > 0 };
  review.history.push({ action, by, ...(opts.note ? { note: opts.note } : {}), at: now() });
  syncExpenseTotal(trip);
  trip.updatedAt = now();
  appendAudit({
    orgId: trip.orgId, actorId: by, actorKind: "human", action: `expense:review:${action}`, subjectKind: "receipt", subjectId: receipt.id,
    payload: { tripId: trip.id, vendor: receipt.vendor, amountZar: receipt.amountZar, rules: review.hits.map((hit) => hit.ruleId), vatClaimed: review.decision.vatClaimed, ...(opts.note ? { note: opts.note } : {}) },
  });
}

/** Finance asks the employee for more. Must run inside db.tx. */
export function requestInfo(receipt: Receipt, message: string, by: string) {
  const trip = tripOf(receipt);
  const review = ensureReview(receipt);
  if (review.state !== "pending") throw new QueueError(`Only a pending receipt can be sent to the employee (it is ${review.state}).`, 409, "not_pending");
  review.state = "awaiting-employee";
  review.infoRequest = { message, requestedBy: by, at: now() };
  review.history.push({ action: "request-info", by, note: message, at: now() });
  receipt.status = "flag";
  trip.updatedAt = now();
  appendAudit({
    orgId: trip.orgId, actorId: by, actorKind: "human", action: "expense:review:request-info", subjectKind: "receipt", subjectId: receipt.id,
    payload: { tripId: trip.id, message },
  });
}

export interface EmployeeResponse {
  message: string;
  receiptAttached?: boolean;
  description?: string;
  invoice?: Pick<InvoiceDetails, "kind" | "supplierVatNumber" | "invoiceNumber" | "recipientName" | "recipientVatNumber">;
}

/** The employee answers; the item returns to pending with the rules evaluated again. Must run inside db.tx. */
export function respondToRequest(receipt: Receipt, input: EmployeeResponse, by: string) {
  const trip = tripOf(receipt);
  const review = ensureReview(receipt);
  if (review.state !== "awaiting-employee" || !review.infoRequest) {
    throw new QueueError("This receipt is not waiting for the employee.", 409, "not_awaiting_employee");
  }
  if (input.receiptAttached !== undefined) receipt.receiptAttached = input.receiptAttached;
  if (input.description !== undefined) receipt.description = input.description;
  if (input.invoice) receipt.invoice = { ...(receipt.invoice ?? {}), ...input.invoice, sample: false };
  review.infoRequest.response = { message: input.message, by, at: now() };
  const { hits, evaluated } = evaluateRules(receipt, claimContext(trip), effectiveRuleSettings(trip.orgId));
  review.hits = hits;
  review.rulesEvaluated = evaluated;
  review.suggestedAction = suggestionFor(hits);
  review.basis = hits.length
    ? `After the employee's answer, ${hits.length} rule${hits.length === 1 ? "" : "s"} still match: ${hits.map((hit) => hit.ruleId).join(", ")}.`
    : "After the employee's answer no enabled rule matches; finance still decides.";
  review.state = "pending";
  review.history.push({ action: "employee-response", by, note: input.message, at: now() });
  receipt.status = "flag";
  trip.updatedAt = now();
  appendAudit({
    orgId: trip.orgId, actorId: by, actorKind: "human", action: "expense:review:employee-response", subjectKind: "receipt", subjectId: receipt.id,
    payload: { tripId: trip.id, supplied: Object.keys(input).filter((key) => key !== "message"), stillMatching: hits.map((hit) => hit.ruleId) },
  });
}

/**
 * A claim with no receipts has nothing to reconcile, VAT-batch or post.
 * Thrown as "operation not allowed" so the advance route answers 409.
 */
export function assertClaimHasReceipts(trip: Trip) {
  if (claimReceipts(trip.id).length === 0) {
    throw new Error("operation not allowed: this claim has no receipts. Add at least one receipt before continuing.");
  }
}

/** Resolve stage may only continue when the claim has receipts and nothing is open. */
export function assertClaimReviewed(trip: Trip) {
  assertClaimHasReceipts(trip);
  const receipts = claimReceipts(trip.id);
  const pending = receipts.filter((receipt) => stateOf(receipt) === "pending").length;
  const waiting = receipts.filter((receipt) => stateOf(receipt) === "awaiting-employee").length;
  if (pending || waiting) {
    throw new Error(`operation not allowed: ${pending} receipt${pending === 1 ? "" : "s"} still need a decision and ${waiting} ${waiting === 1 ? "is" : "are"} waiting for the employee.`);
  }
}

/**
 * After a receipt leaves the claim, receipts flagged only as its duplicate
 * may no longer be. Re-evaluates every undecided receipt with a duplicate
 * hit: a pending one with no hits left passes automatically (with its VAT
 * claim); one awaiting the employee keeps waiting with updated hits.
 * Must run inside db.tx.
 */
export function recheckDuplicates(trip: Trip, actorId: string): string[] {
  const ctx = claimContext(trip);
  const settings = effectiveRuleSettings(trip.orgId);
  const changed: string[] = [];
  for (const receipt of ctx.claimReceipts) {
    const review = receipt.review;
    if (!review || !OPEN_STATES.has(review.state) || !review.hits.some((hit) => hit.ruleId === "duplicate")) continue;
    const { hits, evaluated } = evaluateRules(receipt, ctx, settings);
    if (hits.some((hit) => hit.ruleId === "duplicate")) continue;
    review.hits = hits;
    review.rulesEvaluated = evaluated;
    review.suggestedAction = suggestionFor(hits);
    if (review.state === "pending" && hits.length === 0) {
      review.state = "auto-approved";
      review.basis = `Passed automatically after its duplicate was removed: none of the ${evaluated.length} enabled rules (${RULES_VERSION}) match now.`;
      receipt.status = review.matchStatus === "flag" ? "auto" : review.matchStatus;
      addVatClaim(trip, receipt);
    } else {
      review.basis = `Its duplicate was removed; ${hits.length} rule${hits.length === 1 ? "" : "s"} still match${hits.length === 1 ? "es" : ""}: ${hits.map((hit) => hit.ruleId).join(", ") || "none"}.`;
    }
    review.history.push({ action: "rechecked:duplicate-removed", by: actorId, at: now() });
    changed.push(receipt.id);
  }
  if (changed.length) {
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "ai", action: "expense:rechecked", subjectKind: "trip", subjectId: trip.id,
      payload: { reason: "duplicate-removed", receipts: changed },
    });
  }
  return changed;
}

export type QueueGroup = "pending" | "awaitingEmployee" | "autoApproved" | "handled";
const GROUP_OF: Record<string, QueueGroup> = {
  pending: "pending", "awaiting-employee": "awaitingEmployee", "auto-approved": "autoApproved", approved: "handled", rejected: "handled",
};

/** Display name of a person of the trip's organisation; null for system actors and strangers. */
function nameOf(orgId: string | undefined, userId: string | null | undefined): string | null {
  if (!userId || !orgId) return null;
  const user = db.state.users.find((candidate) => candidate.id === userId && candidate.orgId === orgId);
  return user ? `${user.firstName} ${user.lastName}` : null;
}

/** API view of one queue item. Names are given beside ids so lists need no further lookups. */
export function queueItem(receipt: Receipt) {
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  const orgId = trip?.orgId;
  const review = receipt.review;
  const infoRequest = review?.infoRequest
    ? {
      ...review.infoRequest,
      requestedByName: nameOf(orgId, review.infoRequest.requestedBy),
      response: review.infoRequest.response ? { ...review.infoRequest.response, byName: nameOf(orgId, review.infoRequest.response.by) } : undefined,
    }
    : null;
  return {
    receiptId: receipt.id,
    tripId: receipt.tripId,
    ownerId: trip?.ownerId ?? null,
    ownerName: nameOf(orgId, trip?.ownerId),
    vendor: receipt.vendor,
    amountZar: receipt.amountZar,
    vatZar: receipt.vatZar,
    currency: receipt.currency ?? "ZAR",
    date: receipt.date,
    category: receipt.category,
    source: receipt.source ?? null,
    hasFile: !!receipt.file,
    state: stateOf(receipt),
    suggestedAction: review?.suggestedAction ?? null,
    hits: review?.hits ?? [],
    basis: review?.basis ?? null,
    infoRequest,
    decision: review?.decision ? { ...review.decision, byName: nameOf(orgId, review.decision.by) } : null,
  };
}

export function groupQueue(receipts: Receipt[]) {
  const groups: Record<QueueGroup, ReturnType<typeof queueItem>[]> = { pending: [], awaitingEmployee: [], autoApproved: [], handled: [] };
  for (const receipt of receipts) groups[GROUP_OF[stateOf(receipt)]].push(queueItem(receipt));
  return {
    groups,
    counts: { pending: groups.pending.length, awaitingEmployee: groups.awaitingEmployee.length, autoApproved: groups.autoApproved.length, handled: groups.handled.length },
  };
}
