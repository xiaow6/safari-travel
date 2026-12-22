import { appendAudit, db } from "../db/store";
import { businessNowIso } from "./clock";
import type { Trip, TripApprovalWorkflow } from "../db/schema";
import type { User } from "../db/schema";
import {
  ApprovalRoutingError, approvalPolicyFor, approverForRole, dualApprovalTriggered, requireActiveMember, requireTripOwner,
  resolveApprovalRoute, type ResolvedRoute,
} from "../org/approval-policy";
import { getAuthMode } from "../server/config";
import { applyStandIn, auditDelegations } from "../org/out-of-office";

export function approvalKind(trip: Trip): TripApprovalWorkflow["kind"] {
  return trip.approvalWorkflow?.kind ?? "single";
}

/**
 * No approver is left for a step after the conflict-of-interest rule
 * (round 11 Y3). Same 409 code as any routing failure
 * (approval_routing_unresolved); `reason` marks this case, `userMessage`
 * says to the person who submitted why, and `adminAction` names the setting
 * an administrator should change.
 */
export class ApprovalConflictError extends ApprovalRoutingError {
  readonly reason = "conflict_no_approver";
  constructor(detail: string, readonly userMessage: string, readonly adminAction: string, readonly stage: string) {
    super(detail);
    this.name = "ApprovalConflictError";
  }
}

/** The 409 body for a routing failure: code and message, plus the reason and the setting to change when it is known. */
export function routingErrorBody(error: ApprovalRoutingError): Record<string, unknown> {
  return {
    error: error.message,
    code: error.code,
    ...(error instanceof ApprovalConflictError
      ? { reason: error.reason, userMessage: error.userMessage, adminAction: error.adminAction, stage: error.stage }
      : {}),
  };
}

const personName = (user: User | undefined, fallback: string) => (user ? `${user.firstName} ${user.lastName}` : fallback);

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
  const route = routeWithoutConflicts(trip, kind);
  const steps = route.steps.map(({ key, actorId, roleLabel, conflict, delegation }) => {
    const user = db.state.users.find((candidate) => candidate.id === actorId);
    return { key, actorId, actorName: user ? `${user.firstName} ${user.lastName}` : actorId === "Approval-01" ? "Safiri Policy" : actorId, roleLabel, ...(conflict ? { conflict } : {}), ...(delegation ? { delegation } : {}) };
  });
  return route.kind === "self"
    ? { kind: "self", round, selfCapZar: route.selfCapZar, steps }
    : { kind: route.kind, round, steps };
}

type Conflict = NonNullable<TripApprovalWorkflow["steps"][number]["conflict"]>;
type RoutedStep = ResolvedRoute["steps"][number] & { conflict?: Conflict; delegation?: Step["delegation"] };

/**
 * The approval route with no traveller deciding their own trip.
 *
 * The approvers come from the organisation's settings, as in
 * resolveApprovalRoute (lib/org/approval-policy.ts). When one of them is a
 * traveller on the trip, or, with real sign-in, its owner, the decision goes
 * to that person's manager, else the organisation's finance approver, as long
 * as that person is neither a traveller nor already deciding another step of
 * this route. When nobody qualifies the route is refused with
 * ApprovalRoutingError (409 approval_routing_unresolved). Demonstration
 * sign-in keeps an owner who is their own approver, as before.
 */
export function routeWithoutConflicts(trip: Trip, kind: TripApprovalWorkflow["kind"]): { kind: ResolvedRoute["kind"]; selfCapZar?: number; steps: RoutedStep[] } {
  if (kind === "self") return resolveApprovalRoute(trip, "self");
  const policy = approvalPolicyFor(trip.orgId);
  if (!policy) throw new ApprovalRoutingError(`organisation ${trip.orgId} has no approval settings.`);
  const owner = requireTripOwner(trip);
  const dual = kind === "dual" || dualApprovalTriggered(policy, trip);
  const steps: RoutedStep[] = dual
    ? [
      { key: "approve", actorId: approverForRole(owner, "dept-head").id, roleLabel: "Department head" },
      { key: "finance-approve", actorId: approverForRole(owner, "cfo").id, roleLabel: "CFO" },
    ]
    : [{ key: "approve", actorId: approverForRole(owner, "manager").id, roleLabel: "Manager" }];
  // An approver who is away hands the step to their stand-in; the conflict rule below then applies to the stand-in.
  for (const step of steps) applyStandIn(trip, step, steps);
  const required = getAuthMode() === "required";
  const conflictOf = (id: string): Conflict["reason"] | undefined =>
    id === trip.ownerId ? (required ? "owner" : undefined) : trip.travellerIds.includes(id) ? "traveller" : undefined;
  for (const step of steps) {
    const reason = conflictOf(step.actorId);
    if (!reason) continue;
    const person = db.state.users.find((user) => user.id === step.actorId);
    const taken = new Set(steps.filter((other) => other !== step).map((other) => other.actorId));
    const candidates: Array<[Conflict["via"], () => User]> = [
      ["manager", () => {
        if (!person?.managerId) throw new ApprovalRoutingError(`${step.actorId} has no manager.`);
        return requireActiveMember(trip.orgId, person.managerId, `manager of ${step.actorId}`);
      }],
      ["finance-approver", () => approverForRole(owner, "cfo")],
    ];
    let chosen: { user: User; via: Conflict["via"] } | undefined;
    const rejected: Array<{ via: Conflict["via"]; user?: User; why: "missing" | "taken" | "conflict" }> = [];
    for (const [via, find] of candidates) {
      let user: User;
      try { user = find(); } catch (error) { if (error instanceof ApprovalRoutingError) { rejected.push({ via, why: "missing" }); continue; } throw error; }
      if (conflictOf(user.id) || user.id === trip.ownerId) { rejected.push({ via, user, why: "conflict" }); continue; }
      if (taken.has(user.id)) { rejected.push({ via, user, why: "taken" }); continue; }
      chosen = { user, via };
      break;
    }
    if (!chosen) {
      throw conflictError(trip, step, steps, reason, person, rejected);
    }
    step.conflict = { originalActorId: step.actorId, reason, via: chosen.via };
    step.actorId = chosen.user.id;
  }
  return { kind: dual ? "dual" : "single", steps };
}

/** Words for a step nobody can decide: to the person who submitted, and to an administrator. */
function conflictError(
  trip: Trip, step: RoutedStep, steps: RoutedStep[], reason: Conflict["reason"], person: User | undefined,
  rejected: Array<{ via: Conflict["via"]; user?: User; why: "missing" | "taken" | "conflict" }>,
): ApprovalConflictError {
  const owner = db.state.users.find((user) => user.id === trip.ownerId);
  const role = step.roleLabel.toLowerCase();
  const you = person?.id === trip.ownerId;
  const who = you ? "You are" : `${personName(person, step.actorId)} is`;
  const why = reason === "owner" ? "" : " and travels on this trip";
  const stepOf = (id: string) => steps.find((other) => other !== step && other.actorId === id);
  const explain = rejected.map(({ via, user, why: cause }) => {
    const title = via === "manager" ? (you ? "your manager" : "their manager") : "the finance approver";
    if (cause === "missing") return via === "manager" ? `${you ? "you have" : "they have"} no manager in Safiri` : "no finance approver is set";
    const name = personName(user, title);
    if (cause === "taken") {
      const other = stepOf(user!.id);
      return `${title}, ${name}, already decides ${other ? (other.key === "finance-approve" ? "step two" : "step one") : "another step"}${other ? ` as ${other.roleLabel}` : ""}`;
    }
    return user!.id === trip.ownerId ? `${title} is you` : `${title}, ${name}, travels on this trip`;
  });
  const dept = owner?.department;
  const stepName = step.key === "finance-approve" ? "step two" : steps.length > 1 ? "step one" : "this decision";
  const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const userMessage = `${who} the ${role}${dept && role.includes("department") ? ` for ${dept}` : ""}${why}, so ${you ? "you" : "they"} cannot decide ${you && reason === "owner" ? "your own request" : stepName}. ${cap(explain.join(", and "))}. Ask an administrator to name another approver for ${stepName}.`;
  const adminAction = step.key === "finance-approve"
    ? "Approval settings: choose a finance approver who is not on this trip and does not decide its first step."
    : `Approval settings: name another ${role}${dept ? ` for ${dept}` : ""} (Department heads), or set ${personName(person, step.actorId)}'s manager (People) to someone who does not already decide this trip, so the ${role} step for ${personName(owner, trip.ownerId)}'s trips has an approver.`;
  return new ApprovalConflictError(
    `the ${role} resolved for this trip (${step.actorId}) is ${reason === "owner" ? "its owner" : "a traveller on it"}, and neither their manager nor the finance approver can decide instead.`,
    userMessage, adminAction, step.key,
  );
}

/**
 * Colleagues to fill a party of `count` more travellers: active members of
 * the owner's department, preferring people who would not approve the trip
 * (the owner's manager, department head and finance approver). Approvers are
 * chosen only when nobody else is available; routing then sends the decision
 * elsewhere (routeWithoutConflicts).
 */
export function travelCompanions(owner: User, count: number): string[] {
  if (count <= 0) return [];
  const approvers = new Set<string>();
  for (const role of ["manager", "dept-head", "cfo"] as const) {
    try { approvers.add(approverForRole(owner, role).id); } catch (error) { if (!(error instanceof ApprovalRoutingError)) throw error; }
  }
  const peers = db.state.users.filter((u) => u.orgId === owner.orgId && u.department === owner.department && u.id !== owner.id && !u.deactivatedAt);
  return [...peers.filter((u) => !approvers.has(u.id)), ...peers.filter((u) => approvers.has(u.id))].slice(0, count).map((u) => u.id);
}

/** Audit each step whose approver was replaced because of a conflict of interest. */
export function auditConflicts(trip: Trip, actorId: string): void {
  for (const step of trip.approvalWorkflow?.steps ?? []) {
    if (!step.conflict) continue;
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "system", action: "approval:route:conflict-rerouted",
      subjectKind: "trip", subjectId: trip.id,
      payload: {
        stage: step.key, round: trip.approvalWorkflow?.round ?? 1,
        fromApproverId: step.conflict.originalActorId, toApproverId: step.actorId, via: step.conflict.via,
        reason: step.conflict.reason,
        message: step.conflict.reason === "owner"
          ? `${step.conflict.originalActorId} owns this trip and may not approve it.`
          : `${step.conflict.originalActorId} is a traveller on this trip and may not approve it.`,
      },
    });
  }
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
  auditConflicts(trip, actorId);
  auditDelegations(trip, actorId);
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: "approval:route:resolved",
    subjectKind: "trip", subjectId: trip.id,
    payload: { requestedKind: before.kind, route: routeSummary(trip.approvalWorkflow), totalZar: cartTotal(trip), travellers: trip.travellerIds.length, businessAt: businessNowIso() },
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
  auditConflicts(trip, "SYSTEM");
  auditDelegations(trip, "SYSTEM");
  const from = routeSummary(before)!;
  const to = routeSummary(next)!;
  appendAudit({
    orgId: trip.orgId, actorId: "SYSTEM", actorKind: "system", action: "approval:route:re-resolved",
    subjectKind: "trip", subjectId: trip.id,
    payload: { from, to, routeChanged: from.kind !== to.kind || from.approvers.join() !== to.approvers.join(), totalZar: cartTotal(trip), businessAt: businessNowIso() },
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
