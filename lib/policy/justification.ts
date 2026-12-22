/**
 * Out-of-policy justification (Navan study R2).
 *
 * When the cart, or any item in it, is not fully within policy, submitting it
 * for approval needs the traveller's reason: at least 10 characters after
 * trimming. Within-policy carts need none. The reason is stored on the trip
 * (`policyJustification`), written to the audit log, and shown to approvers.
 * The runner checks it at plan → approval (advanceTrip, confirm-plan).
 */
import { businessNowIso } from "../pipeline/clock";
import { appendAudit } from "../db/store";
import type { PolicyJustification, SubmissionHold, Trip } from "../db/schema";
import { RULE_LABELS, type PolicyEvaluation, type PolicyRuleId } from "./rules";
import { evaluateTripPolicy } from "./trip";
import { destinationNoticeForTrip } from "./destinations";

export const MIN_JUSTIFICATION_CHARS = 10;

export type { PolicyJustification };

export class JustificationRequiredError extends Error {
  readonly code = "policy_justification_required";
  constructor(readonly evaluation: PolicyEvaluation) {
    // Wording shown to the traveller (D5): rule names, not rule ids; the ids stay in .evaluation.
    const points = exceptionIds(evaluation).map((id) => RULE_LABELS[id]?.en ?? "travel policy");
    super(`This trip is outside travel policy on ${[...new Set(points)].join(", ")}. Give a reason of at least ${MIN_JUSTIFICATION_CHARS} characters before submitting it for approval.`);
    this.name = "JustificationRequiredError";
  }
}

export function exceptionIds(evaluation: PolicyEvaluation): PolicyRuleId[] {
  return [...new Set(evaluation.results.filter((r) => r.outcome !== "within").map((r) => r.ruleId))];
}

export function justificationRequired(evaluation: PolicyEvaluation | undefined): boolean {
  return !!evaluation && evaluation.outcome !== "within";
}

/** Trimmed reason when it is long enough (counted in characters, not bytes); otherwise undefined. */
export function cleanJustification(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const trimmed = text.trim();
  return [...trimmed].length >= MIN_JUSTIFICATION_CHARS ? trimmed.slice(0, 2_000) : undefined;
}

export function justificationOf(trip: Trip): PolicyJustification | undefined {
  return trip.policyJustification;
}

/** True when submitting this trip now would be refused for lack of a reason. */
export function submissionNeedsJustification(trip: Trip): boolean {
  if (!justificationRequired(evaluateTripPolicy(trip))) return false;
  const existing = justificationOf(trip);
  return !(existing && existing.round === (trip.approvalWorkflow?.round ?? 1));
}

/**
 * Check a submission. Throws JustificationRequiredError when the cart is out
 * of policy and neither `text` nor a reason already on this round is valid.
 * Returns the evaluation and the reason to record (if a new one was given).
 */
export function assertSubmissionJustified(trip: Trip, text?: unknown): { evaluation: PolicyEvaluation | undefined; justification?: string } {
  const evaluation = evaluateTripPolicy(trip);
  const given = cleanJustification(text);
  if (!justificationRequired(evaluation)) return { evaluation, ...(given ? { justification: given } : {}) };
  const existing = justificationOf(trip);
  const round = trip.approvalWorkflow?.round ?? 1;
  if (!given && !(existing && existing.round === round)) throw new JustificationRequiredError(evaluation!);
  return { evaluation, ...(given ? { justification: given } : {}) };
}

/** Store the reason on the trip and in the audit log. Call inside db.tx. */
export function recordJustification(trip: Trip, text: string, actorId: string, evaluation: PolicyEvaluation | undefined): PolicyJustification {
  const record: PolicyJustification = {
    text,
    submittedBy: actorId,
    at: businessNowIso(),
    outcome: evaluation?.outcome ?? "within",
    ruleIds: evaluation ? exceptionIds(evaluation) : [],
    round: trip.approvalWorkflow?.round ?? 1,
  };
  trip.policyJustification = record;
  appendAudit({
    orgId: trip.orgId,
    actorId,
    actorKind: "human",
    action: "policy:justification",
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { text, outcome: record.outcome, ruleIds: record.ruleIds, round: record.round },
  });
  return record;
}

/**
 * Mark a planned trip as waiting for the traveller's reason (the runner did
 * not submit it), or as not submittable because its destination is blocked. Returns false, and clears any old hold, when none is needed.
 */
export function holdForJustification(trip: Trip): boolean {
  const destination = destinationNoticeForTrip(trip);
  if (destination?.level === "blocked") {
    const evaluation = evaluateTripPolicy(trip);
    trip.submissionHold = {
      code: "destination_blocked",
      minChars: MIN_JUSTIFICATION_CHARS,
      outcome: evaluation?.outcome ?? "within",
      ruleIds: evaluation ? exceptionIds(evaluation) : [],
      results: evaluation?.results ?? [],
      at: businessNowIso(),
      destination,
    };
    return true;
  }
  if (!submissionNeedsJustification(trip)) {
    delete trip.submissionHold;
    return false;
  }
  const evaluation = evaluateTripPolicy(trip)!;
  const hold: SubmissionHold = {
    code: "policy_justification_required",
    minChars: MIN_JUSTIFICATION_CHARS,
    outcome: evaluation.outcome,
    ruleIds: exceptionIds(evaluation),
    results: evaluation.results,
    at: businessNowIso(),
  };
  trip.submissionHold = hold;
  return true;
}
