import { db } from "../db/store";
import type { Trip, TripApprovalWorkflow } from "../db/schema";
import { resolveApprovalRoute } from "../org/approval-policy";

export function approvalKind(trip: Trip): TripApprovalWorkflow["kind"] {
  return trip.approvalWorkflow?.kind ?? "single";
}

/**
 * Snapshot the approvers for a trip from the organisation's approval settings
 * and the traveller's manager. Trips keep this snapshot, so later setting
 * changes affect new routes only. Throws ApprovalRoutingError when an
 * approver cannot be resolved; there is no fallback person.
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
