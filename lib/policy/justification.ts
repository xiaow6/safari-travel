/**
 * Out-of-policy justification (Navan study R2).
 *
 * When the cart, or any item in it, is not fully within policy, submitting it
 * for approval needs the traveller's reason: at least 10 characters after
 * trimming. Within-policy carts need none. The reason is stored on the trip
 * (`policyJustification`), written to the audit log, and shown to approvers.
 *
 * Stored on the trip record without a schema entry yet (lib/db/schema.ts is
 * owned elsewhere); see TripPolicyFields.
 */
import { appendAudit } from "../db/store";
import type { Trip } from "../db/schema";
import type { PolicyEvaluation, PolicyRuleId } from "./rules";
import { evaluateTripPolicy } from "./trip";

export const MIN_JUSTIFICATION_CHARS = 10;

export interface PolicyJustification {
  text: string;
  submittedBy: string;
  submittedAt: string;
  /** Cart outcome the reason was given for. */
  outcome: PolicyEvaluation["outcome"];
  /** Rules that were not "within" at submission. */
  ruleIds: PolicyRuleId[];
  /** Approval round it was given in. */
  round: number;
}

/** Trip fields this module stores. To be declared on Trip in lib/db/schema.ts. */
export interface TripPolicyFields {
  policyJustification?: PolicyJustification;
}

export class JustificationRequiredError extends Error {
  readonly code = "policy_justification_required";
  constructor(readonly evaluation: PolicyEvaluation) {
    super(`This trip is outside travel policy (${exceptionIds(evaluation).join(", ")}). Add a justification of at least ${MIN_JUSTIFICATION_CHARS} characters before submitting it for approval.`);
    this.name = "JustificationRequiredError";
  }
}

const fields = (trip: Trip) => trip as Trip & TripPolicyFields;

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
  return fields(trip).policyJustification;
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
    submittedAt: new Date().toISOString(),
    outcome: evaluation?.outcome ?? "within",
    ruleIds: evaluation ? exceptionIds(evaluation) : [],
    round: trip.approvalWorkflow?.round ?? 1,
  };
  fields(trip).policyJustification = record;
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
