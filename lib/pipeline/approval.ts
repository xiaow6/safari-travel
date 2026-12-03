import { db } from "../db/store";
import type { Trip, TripApprovalWorkflow } from "../db/schema";

export function approvalKind(trip: Trip): TripApprovalWorkflow["kind"] {
  return trip.approvalWorkflow?.kind ?? "single";
}

/** Resolve fixed demo roles from actual people records; never trust seed-supplied actors. */
export function createApprovalWorkflow(trip: Trip, kind = approvalKind(trip)): TripApprovalWorkflow {
  const round = trip.approvalWorkflow?.round ?? 1;
  const owner = db.state.users.find((user) => user.id === trip.ownerId);
  const manager = owner?.managerId ?? "USR-tshabalala";
  const step = (key: TripApprovalWorkflow["steps"][number]["key"], actorId: string, roleLabel: string) => {
    const user = db.state.users.find((candidate) => candidate.id === actorId);
    return { key, actorId, actorName: user ? `${user.firstName} ${user.lastName}` : actorId === "Approval-01" ? "Safiri Policy" : actorId, roleLabel };
  };
  if (kind === "self") {
    return { kind, round, selfCapZar: 12_000, steps: [step("policy-auto", "Approval-01", "Automatic policy check"), step("self-confirm", trip.ownerId, "Traveller")] };
  }
  if (kind === "dual") {
    return { kind, round, steps: [step("approve", "USR-tshabalala", "Department head"), step("finance-approve", "USR-mandla", "CFO")] };
  }
  return { kind: "single", round, steps: [step("approve", manager, "Manager")] };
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
