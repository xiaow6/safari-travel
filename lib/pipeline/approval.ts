import { appendAudit, db } from "../db/store";
import type { Trip, TripApprovalWorkflow } from "../db/schema";
import { ApprovalRoutingError, requireActiveMember, resolveApprovalRoute } from "../org/approval-policy";

export function approvalKind(trip: Trip): TripApprovalWorkflow["kind"] {
  return trip.approvalWorkflow?.kind ?? "single";
}

type Workflow = TripApprovalWorkflow;
type Step = Workflow["steps"][number];

/**
 * A new booking trip records only the requested kind of approval; nobody is
 * named until the trip is submitted (resolveRouteAtSubmission). Steps stay
 * empty so no approver gains access to, or authority over, a draft.
 */
export function draftApprovalWorkflow(trip: Trip): TripApprovalWorkflow {
  return { kind: approvalKind(trip), round: trip.approvalWorkflow?.round ?? 1, steps: [] };
}

/**
 * Resolve the approvers for a trip from its current contents and the
 * organisation's current approval settings. Keeps the trip's round. Throws
 * ApprovalRoutingError when an approver cannot be resolved; there is no
 * fallback person.
 */
export function createApprovalWorkflow(trip: Trip, kind = approvalKind(trip)): TripApprovalWorkflow {
  const round = trip.approvalWorkflow?.round ?? 1;
  const route = resolveApprovalRoute(trip, kind);
  const steps = route.steps.map(({ key, actorId, roleLabel }) => {
    const user = db.state.users.find((candidate) => candidate.id === actorId);
    return { key, actorId, actorName: user ? `${user.firstName} ${user.lastName}` : actorId === "Approval-01" ? "Safiri Policy" : actorId, roleLabel };
  });
  return route.kind === "self"
    ? { kind: "self", round, selfCapZar: route.selfCapZar, steps }
    : { kind: route.kind, round, steps };
}

const routeSummary = (workflow: Workflow | undefined) => workflow
  ? { kind: workflow.kind, round: workflow.round ?? 1, approvers: workflow.steps.map((step) => `${step.key}:${step.actorId}`) }
  : null;

/**
 * Submission (plan → confirm-plan): the route and approvers are decided here,
 * from the cart and settings as they are now. Trips saved before approval
 * workflows existed keep their historical single-approval path.
 */
export function resolveRouteAtSubmission(trip: Trip, actorId: string): void {
  if (!trip.approvalWorkflow) return;
  const before = trip.approvalWorkflow;
  trip.approvalWorkflow = createApprovalWorkflow(trip, approvalKind(trip));
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: "approval:route:resolved",
    subjectKind: "trip", subjectId: trip.id,
    payload: { requestedKind: before.kind, route: routeSummary(trip.approvalWorkflow), totalZar: cartTotal(trip), travellers: trip.travellerIds.length },
  });
}

/**
 * Price rise past tolerance: a new approval round on a route resolved again
 * for the new amount (self-service becomes manager approval; a single
 * approval may become two). The change is audited.
 */
export function resolveRouteForReapproval(trip: Trip): void {
  if (!trip.approvalWorkflow) return;
  const before = trip.approvalWorkflow;
  const requested = before.kind === "self" ? "single" : before.kind;
  const next = createApprovalWorkflow(trip, requested);
  next.round = (before.round ?? 1) + 1;
  trip.approvalWorkflow = next;
  const from = routeSummary(before)!;
  const to = routeSummary(next)!;
  appendAudit({
    orgId: trip.orgId, actorId: "SYSTEM", actorKind: "system", action: "approval:route:re-resolved",
    subjectKind: "trip", subjectId: trip.id,
    payload: { from, to, routeChanged: from.kind !== to.kind || from.approvers.join() !== to.approvers.join(), totalZar: cartTotal(trip) },
  });
}

const cartTotal = (trip: Trip) => trip.bookings.reduce((sum, booking) => sum + booking.amountZar, 0);

/**
 * Expected route for display while a trip is still a draft. Never stored and
 * never used to authorise anything: the route is decided at submission.
 */
export function previewApprovalRoute(trip: Trip): { kind: Workflow["kind"]; steps: Step[] } | { error: string; code: string } {
  try {
    const { kind, steps } = createApprovalWorkflow(trip, approvalKind(trip));
    return { kind, steps };
  } catch (error) {
    if (error instanceof ApprovalRoutingError) return { error: error.message, code: error.code };
    throw error;
  }
}

/**
 * Hand the current approval gate of a trip to another person (for example
 * when the recorded approver has left). Must run inside db.tx. Throws
 * ApprovalRoutingError (unusable person) or ReassignmentError (wrong state).
 */
export class ReassignmentError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = "ReassignmentError"; }
}

export function reassignCurrentApprover(trip: Trip, toUserId: string, adminId: string, reason: string): { from: string; to: string; stage: string; round: number } {
  const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === trip.stage);
  if (!step || (step.key !== "approve" && step.key !== "finance-approve")) {
    throw new ReassignmentError("This trip is not waiting for an approver's decision.", "not_awaiting_approval");
  }
  const target = requireActiveMember(trip.orgId, toUserId, "new approver");
  if (target.id === trip.ownerId) throw new ReassignmentError("Nobody may approve their own trip.", "owner_cannot_approve");
  if (target.id === step.actorId) throw new ReassignmentError("This person already holds the decision.", "same_approver");
  const from = step.actorId;
  step.actorId = target.id;
  step.actorName = `${target.firstName} ${target.lastName}`;
  const round = trip.approvalWorkflow!.round ?? 1;
  trip.updatedAt = new Date().toISOString();
  appendAudit({
    orgId: trip.orgId, actorId: adminId, actorKind: "human", action: "admin:approval:reassign",
    subjectKind: "trip", subjectId: trip.id,
    payload: { stage: step.key, round, fromApproverId: from, toApproverId: target.id, reason },
  });
  return { from, to: target.id, stage: step.key, round };
}

export function currentApprovalActor(trip: Trip) {
  return trip.approvalWorkflow?.steps?.find((step) => step.key === trip.stage);
}

export function hasGateApproval(trip: Trip, key: TripApprovalWorkflow["steps"][number]["key"]): boolean {
  const step = trip.approvalWorkflow?.steps?.find((candidate) => candidate.key === key);
  const latest = [...trip.approvals].reverse().find((decision) => decision.stepId === key && (decision.round ?? 1) === (trip.approvalWorkflow?.round ?? 1));
  return !!step && !!latest && latest.approverId === step.actorId && ["approve", "approve-with-note", "auto"].includes(latest.decision);
}

/** Defence in depth at both mock reservation and payment boundaries. */
export function assertBookingAuthorised(trip: Trip): void {
  if (trip.status === "cancelled" || trip.stage === "cancelled") throw new Error("Booking not allowed: this trip is cancelled.");
  if (trip.dynamicReapprovalDeltaZar && trip.dynamicReapprovalDeltaZar > 0) throw new Error("Booking not allowed: the revised price needs approval.");
  const total = trip.bookings.reduce((sum, booking) => sum + booking.amountZar, 0);
  if (trip.approvedCapZar && total > trip.approvedCapZar * 1.05) throw new Error("Booking not allowed: the revised price needs approval.");
  if (!trip.approvalWorkflow) return; // compatibility for historical records
  const required = approvalKind(trip) === "self" ? ["policy-auto", "self-confirm"]
    : approvalKind(trip) === "dual" ? ["approve", "finance-approve"] : ["approve"];
  if (!required.every((key) => hasGateApproval(trip, key as TripApprovalWorkflow["steps"][number]["key"]))) {
    throw new Error("Booking not allowed: every required approval must be completed first.");
  }
}

export function assertCartEditable(trip: Trip): void {
  if (trip.paymentRecord || ["booked", "cancelled", "completed", "in-flight"].includes(trip.status) || (trip.stage && !["plan", "self-confirm", "approve", "search"].includes(trip.stage))) {
    throw new Error("Cart not allowed to change at this stage.");
  }
}
