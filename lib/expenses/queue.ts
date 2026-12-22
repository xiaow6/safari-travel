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
import { getDemoNow, getDemoVatBatch } from "../server/config";
import { usesDemoCalendar } from "../pipeline/calendar";
import { effectiveRuleSettings } from "./config";
import { EXPENSE_RULES, RULES_VERSION } from "./rules";
import type { InvoiceDetails, ReceiptReview, RuleContext, RuleHit, RuleSetting, SuggestedAction } from "./types";
import { DEFAULT_WORKING_DAY, workingHoursBetween } from "../org/working-time";
import { employeeAsk } from "./employee-ask";

/** Rule titles as finance reads them ("Possible duplicate, Tax invoice incomplete"); the ids stay in hits[].ruleId. */
const titles = (hits: RuleHit[]) => hits.map((hit) => hit.title).join(", ");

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
    // Allowance lines (per diem, mileage) have no receipt: receipt rules do not apply.
    if (receipt.allowance && rule.appliesTo !== "all") continue;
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

/** Every line of a claim: receipts and allowance lines. */
export const claimReceipts = (tripId: string) => db.state.receipts.filter((receipt) => receipt.tripId === tripId);

/**
 * D4: a claim reaches finance when the employee submits it, which is the step
 * that leaves the match stage (operation review-flags). Until then its
 * receipts are the employee's draft: in no finance list, count or decision.
 * Receipts outside an expense claim count as submitted.
 */
export const claimSubmitted = (trip: Trip | undefined): boolean =>
  !!trip && (trip.pipeline !== "expense" || (trip.stage ?? "match") !== "match");

export const receiptSubmitted = (receipt: Receipt): boolean =>
  claimSubmitted(db.state.trips.find((trip) => trip.id === receipt.tripId));

/** When the claim was submitted (real clock of the audit entry); null while it is a draft or unknown. */
export function claimSubmittedAt(trip: Trip | undefined): string | null {
  if (!trip || !claimSubmitted(trip) || trip.pipeline !== "expense") return null;
  for (let i = db.state.auditLog.length - 1; i >= 0; i -= 1) {
    const entry = db.state.auditLog[i];
    if (entry.subjectId === trip.id && entry.action === "expense:match:done") return entry.at;
  }
  return null;
}

/** People-facing words for a review state (D5: no internal values in messages). */
export const STATE_WORDS: Record<string, string> = {
  pending: "waiting for a decision", "awaiting-employee": "waiting for the employee", "auto-approved": "approved automatically",
  approved: "approved", rejected: "rejected",
};

function assertSubmitted(trip: Trip) {
  if (!claimSubmitted(trip)) {
    throw new QueueError("The employee has not submitted this claim yet; finance can act on it once it is submitted.", 409, "claim_not_submitted");
  }
}

function claimContext(trip: Trip): RuleContext {
  const source = trip.sourceTripId ? db.state.trips.find((candidate) => candidate.id === trip.sourceTripId) : undefined;
  const created = Date.parse(trip.createdAt);
  const submittedAt = usesDemoCalendar() ? getDemoNow() : new Date(Number.isFinite(created) ? created : Date.now());
  const lines = claimReceipts(trip.id);
  return {
    trip,
    claimReceipts: lines.filter((line) => !line.allowance),
    allowances: lines.filter((line) => !!line.allowance),
    sourceBookings: source?.bookings ?? [],
    ...(source ? { sourceTravellerCount: source.travellerIds.length } : {}),
    submittedAt,
  };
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
    batchId: usesDemoCalendar()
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
  for (const receipt of claimReceipts(trip.id)) {
    if (receipt.review) continue;
    const { hits, evaluated } = evaluateRules(receipt, ctx, settings);
    const review: ReceiptReview = {
      state: hits.length ? "pending" : "auto-approved",
      hits,
      suggestedAction: suggestionFor(hits),
      basis: hits.length
        ? `${hits.length === 1 ? "1 rule" : `${hits.length} rules`} matched: ${titles(hits)}.`
        : `Passed automatically: none of the ${evaluated.length} enabled rules matched.`,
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
  assertSubmitted(trip);
  const review = ensureReview(receipt);
  if (!opts.override && !OPEN_STATES.has(review.state)) {
    throw new QueueError(`This receipt is not waiting for a decision (it is ${STATE_WORDS[review.state] ?? "already decided"}).`, 409, "not_open");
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
  assertSubmitted(trip);
  const review = ensureReview(receipt);
  if (review.state !== "pending") throw new QueueError(`Only a receipt waiting for a decision can be sent back to the employee (it is ${STATE_WORDS[review.state] ?? "already decided"}).`, 409, "not_pending");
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
  /** A document the employee attaches with the answer (stored already; lib/expenses/storage.ts). */
  file?: Omit<import("./types").ReceiptFileMeta, "uploadedAt" | "uploadedBy">;
  receiptAttached?: boolean;
  description?: string;
  invoice?: Pick<InvoiceDetails, "kind" | "supplierVatNumber" | "invoiceNumber" | "recipientName" | "recipientVatNumber">;
}

/**
 * The employee answers; the item returns to pending with the rules evaluated
 * again. Must run inside db.tx. Returns the storage key of a document the
 * answer replaced (delete it after commit).
 */
export function respondToRequest(receipt: Receipt, input: EmployeeResponse, by: string): { replacedKey: string | null } {
  const trip = tripOf(receipt);
  const review = ensureReview(receipt);
  if (review.state !== "awaiting-employee" || !review.infoRequest) {
    throw new QueueError("This receipt is not waiting for the employee.", 409, "not_awaiting_employee");
  }
  let replacedKey: string | null = null;
  if (input.file) {
    replacedKey = receipt.file?.key ?? null;
    receipt.file = { ...input.file, uploadedAt: now(), uploadedBy: by };
    receipt.receiptAttached = true;
  } else if (input.receiptAttached !== undefined) receipt.receiptAttached = input.receiptAttached;
  if (input.description !== undefined) receipt.description = input.description;
  if (input.invoice) receipt.invoice = { ...(receipt.invoice ?? {}), ...input.invoice, sample: false };
  review.infoRequest.response = { message: input.message, by, at: now() };
  const { hits, evaluated } = evaluateRules(receipt, claimContext(trip), effectiveRuleSettings(trip.orgId));
  review.hits = hits;
  review.rulesEvaluated = evaluated;
  review.suggestedAction = suggestionFor(hits);
  review.basis = hits.length
    ? `After the employee's answer, ${hits.length === 1 ? "1 rule still matches" : `${hits.length} rules still match`}: ${titles(hits)}.`
    : "After the employee's answer no enabled rule matches; finance still decides.";
  review.state = "pending";
  review.history.push({ action: "employee-response", by, note: input.message, at: now() });
  receipt.status = "flag";
  trip.updatedAt = now();
  appendAudit({
    orgId: trip.orgId, actorId: by, actorKind: "human", action: "expense:review:employee-response", subjectKind: "receipt", subjectId: receipt.id,
    payload: {
      tripId: trip.id, supplied: Object.keys(input).filter((key) => key !== "message"), stillMatching: hits.map((hit) => hit.ruleId),
      ...(input.file ? { file: { sha256: input.file.sha256, size: input.file.size, contentType: input.file.contentType } } : {}),
    },
  });
  return { replacedKey };
}

/**
 * A claim with no receipts has nothing to reconcile, VAT-batch or post.
 * Thrown as "operation not allowed" so the advance route answers 409.
 */
export function assertClaimHasReceipts(trip: Trip) {
  if (claimReceipts(trip.id).length === 0) {
    throw new Error("operation not allowed: this claim has no receipts. Add at least one receipt or allowance (per diem, mileage) before continuing.");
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

export interface RecheckReason {
  /** Short key for history and audit, e.g. "duplicate-removed". */
  key: string;
  /** Completes "Passed automatically after …" and "… : N rules match", e.g. "its duplicate was removed". */
  after: string;
}

/**
 * Something else on the claim changed (a receipt removed, a per diem added or
 * removed): re-evaluate the undecided receipts whose result for `ruleId`
 * changes. Must run inside db.tx.
 * - gains the hit: an auto-approved receipt goes to pending (VAT claim
 *   withdrawn); an open one gets the new hit;
 * - loses the hit: a pending receipt that had only that rule's hit passes
 *   automatically (with its VAT claim); otherwise the hits are updated and it
 *   stays where it is, so finance keeps the decisions it is owed.
 */
export function recheckRule(trip: Trip, actorId: string, ruleId: string, reason: RecheckReason): string[] {
  const ctx = claimContext(trip);
  const settings = effectiveRuleSettings(trip.orgId);
  const changed: string[] = [];
  for (const receipt of ctx.claimReceipts) {
    const review = receipt.review;
    if (!review || !["pending", "awaiting-employee", "auto-approved"].includes(review.state)) continue;
    const had = review.hits.some((hit) => hit.ruleId === ruleId);
    const onlyThatRule = review.hits.every((hit) => hit.ruleId === ruleId);
    const { hits, evaluated } = evaluateRules(receipt, ctx, settings);
    const has = hits.some((hit) => hit.ruleId === ruleId);
    if (had === has) continue;
    review.hits = hits;
    review.rulesEvaluated = evaluated;
    review.suggestedAction = suggestionFor(hits);
    const matching = hits.length ? `${hits.length === 1 ? "1 rule matches" : `${hits.length} rules match`}: ${titles(hits)}` : "no rule matches";
    if (has && review.state === "auto-approved") {
      review.state = "pending";
      receipt.status = "flag";
      dropVatClaim(receipt);
      review.basis = `Sent to finance after ${reason.after}: ${matching}.`;
    } else if (!has && review.state === "pending" && hits.length === 0 && onlyThatRule) {
      review.state = "auto-approved";
      review.basis = `Passed automatically after ${reason.after}: none of the ${evaluated.length} enabled rules match now.`;
      receipt.status = review.matchStatus === "flag" ? "auto" : review.matchStatus;
      addVatClaim(trip, receipt);
    } else {
      review.basis = `Checked again after ${reason.after}; ${matching}.`;
    }
    review.history.push({ action: `rechecked:${reason.key}`, by: actorId, at: now() });
    changed.push(receipt.id);
  }
  if (changed.length) {
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "ai", action: "expense:rechecked", subjectKind: "trip", subjectId: trip.id,
      payload: { reason: reason.key, rule: ruleId, receipts: changed },
    });
  }
  return changed;
}

/** After a receipt leaves or changes: receipts flagged only as its duplicate may now pass. */
export const recheckDuplicates = (trip: Trip, actorId: string) =>
  recheckRule(trip, actorId, "duplicate", { key: "duplicate-removed", after: "its duplicate was removed" });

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

const OPENING_ACTIONS = /^(screened:pending|request-info|employee-response|edited|rechecked:)/;

/** When the item entered its current open state (pending or awaiting the employee). */
function openedAt(receipt: Receipt, submittedAt: string | null): string | null {
  const review = receipt.review;
  if (!review || !OPEN_STATES.has(review.state)) return null;
  const entry = [...review.history].reverse().find((item) => OPENING_ACTIONS.test(item.action));
  const opened = entry?.at ?? review.history[0]?.at ?? null;
  // Finance's clock starts when the claim reaches it, not when the receipt was typed in.
  if (opened && submittedAt && Date.parse(submittedAt) > Date.parse(opened)) return submittedAt;
  return opened;
}

/**
 * API view of one queue item. Names are given beside ids so lists need no
 * further lookups. For sorting: amountAtStakeZar (what approving pays out)
 * and ageWorkingHours (working hours in the current open state, on the
 * organisation's working day; null once decided).
 */
export function queueItem(receipt: Receipt, at: Date = new Date()) {
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  const orgId = trip?.orgId;
  const review = receipt.review;
  const submitted = claimSubmitted(trip);
  const submittedAt = claimSubmittedAt(trip);
  const opened = submitted ? openedAt(receipt, submittedAt) : null;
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
    claimSubmitted: submitted,
    claimSubmittedAt: submittedAt,
    vendor: receipt.vendor,
    amountZar: receipt.amountZar,
    vatZar: receipt.vatZar,
    currency: receipt.currency ?? "ZAR",
    amountOriginal: receipt.amountOriginal ?? null,
    /** Foreign currency: where the rand amount came from (reference table or typed), with the rate and its date. */
    fx: receipt.fx ?? null,
    date: receipt.date,
    category: receipt.category,
    source: receipt.source ?? null,
    hasFile: !!receipt.file,
    allowance: receipt.allowance ?? null,
    amountAtStakeZar: receipt.amountZar,
    vatAtStakeZar: receipt.vatZar,
    openedAt: opened,
    ageWorkingHours: opened ? workingHoursBetween(new Date(opened), at, workingDayOf(orgId)) : null,
    state: stateOf(receipt),
    suggestedAction: review?.suggestedAction ?? null,
    hits: review?.hits ?? [],
    /** While open: what to ask the employee, following the rules that matched (lib/expenses/employee-ask.ts). */
    employeeAsk: review && OPEN_STATES.has(review.state) ? employeeAsk(review.hits) : null,
    basis: review?.basis ?? null,
    infoRequest,
    decision: review?.decision ? { ...review.decision, byName: nameOf(orgId, review.decision.by) } : null,
  };
}

/** The organisation's working day (approval settings), else 08:00–17:00. */
function workingDayOf(orgId: string | undefined) {
  const sla = orgId ? db.state.organizations.find((org) => org.id === orgId)?.approvalSla : undefined;
  return sla ? { startHour: sla.dayStartHour, endHour: sla.dayEndHour } : DEFAULT_WORKING_DAY;
}

/** Finance's queue: receipts of submitted claims only (D4); drafts are left out of every group and count. */
export function groupQueue(receipts: Receipt[], at: Date = new Date()) {
  const groups: Record<QueueGroup, ReturnType<typeof queueItem>[]> = { pending: [], awaitingEmployee: [], autoApproved: [], handled: [] };
  const submitted = new Map<string, boolean>();
  for (const receipt of receipts) {
    if (!submitted.has(receipt.tripId)) submitted.set(receipt.tripId, receiptSubmitted(receipt));
    if (!submitted.get(receipt.tripId)) continue;
    groups[GROUP_OF[stateOf(receipt)]].push(queueItem(receipt, at));
  }
  return {
    groups,
    counts: { pending: groups.pending.length, awaitingEmployee: groups.awaitingEmployee.length, autoApproved: groups.autoApproved.length, handled: groups.handled.length },
  };
}
