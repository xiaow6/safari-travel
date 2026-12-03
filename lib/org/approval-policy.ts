/**
 * Organisation-level approval routing: who decides a booking and when two
 * decisions are needed. The direct manager comes from User.managerId; the
 * rest comes from Organization.approvalPolicy. Nothing here falls back to a
 * fixed person: an approver that cannot be resolved refuses the route.
 */
import { appendAudit, db } from "../db/store";
import type { OrgApprovalPolicy, Organization, Trip, User } from "../db/schema";
import { getAuthMode } from "../server/config";

/** Thrown when a trip cannot be routed; the trip is not created or advanced. */
export class ApprovalRoutingError extends Error {
  readonly code = "approval_routing_unresolved";
  constructor(message: string) {
    super(`Approval routing failed: ${message} An administrator must update the approval settings or the traveller's manager.`);
    this.name = "ApprovalRoutingError";
  }
}

export const DEMO_ORG_ID = "ORG-stdbank";

/**
 * Seeded configuration for the demonstration tenant. Equivalent to the
 * routing that used to be written into the pipeline: department head
 * Lerato Tshabalala, CFO Mandla Pieterse, R 12,000 self-service allowance,
 * and Lerato as approver for travellers without a manager.
 */
export function demoApprovalPolicy(): OrgApprovalPolicy {
  return {
    noManagerApproverId: "USR-tshabalala",
    departmentHeadId: "USR-tshabalala",
    departmentHeads: {},
    financeApproverId: "USR-mandla",
    selfServiceCapZar: 12_000,
    // Two-step approval in the demo is only ever requested explicitly (scenario 02).
    dualApproval: { minTotalZar: null, minTravellers: null },
  };
}

export const isActive = (user: User) => !user.deactivatedAt;

export function orgMember(orgId: string, userId: string | null | undefined): User | undefined {
  if (!userId) return undefined;
  return db.state.users.find((user) => user.id === userId && user.orgId === orgId);
}

/**
 * The organisation's policy. Data files written before this setting existed
 * hold the demonstration tenant without it: that one tenant is backfilled
 * once with its seeded equivalent (and audited). Any other organisation
 * without a policy cannot route approvals. Call inside db.tx.
 */
export function approvalPolicyFor(orgId: string): OrgApprovalPolicy | undefined {
  const org = db.state.organizations.find((candidate) => candidate.id === orgId);
  if (!org) return undefined;
  if (!org.approvalPolicy && org.id === DEMO_ORG_ID && legacyDemoTenant(org)) {
    org.approvalPolicy = { ...demoApprovalPolicy(), updatedAt: new Date().toISOString(), updatedBy: "SYSTEM" };
    appendAudit({
      orgId: org.id,
      actorId: "SYSTEM",
      actorKind: "system",
      action: "admin:approval-policy:backfill",
      subjectKind: "policy",
      subjectId: org.id,
      payload: { reason: "data file predates approval settings", policy: summarisePolicy(org.approvalPolicy) },
    });
  }
  return org.approvalPolicy;
}

function legacyDemoTenant(org: Organization): boolean {
  const policy = demoApprovalPolicy();
  return [policy.departmentHeadId, policy.financeApproverId].every((id) => !!orgMember(org.id, id));
}

/** Stable, credential-free view for audit payloads and API responses. */
export function summarisePolicy(policy: OrgApprovalPolicy) {
  return {
    noManagerApproverId: policy.noManagerApproverId,
    departmentHeadId: policy.departmentHeadId,
    departmentHeads: { ...policy.departmentHeads },
    financeApproverId: policy.financeApproverId,
    selfServiceCapZar: policy.selfServiceCapZar,
    dualApproval: { ...policy.dualApproval },
  };
}

function requirePolicy(orgId: string): OrgApprovalPolicy {
  const policy = approvalPolicyFor(orgId);
  if (!policy) throw new ApprovalRoutingError(`organisation ${orgId} has no approval settings.`);
  return policy;
}

/**
 * The one "is this a usable approver" check: an active person of `orgId`.
 * Shared by route resolution, role lookup and reassignment.
 */
export function requireActiveMember(orgId: string, userId: string | null | undefined, what: string): User {
  if (!userId) throw new ApprovalRoutingError(`no ${what} is configured.`);
  const user = orgMember(orgId, userId);
  if (!user) throw new ApprovalRoutingError(`the ${what} (${userId}) is not a member of this organisation.`);
  if (!isActive(user)) throw new ApprovalRoutingError(`the ${what} (${userId}) is deactivated.`);
  return user;
}

export function requireTripOwner(trip: Trip): User {
  const owner = orgMember(trip.orgId, trip.ownerId);
  if (!owner) throw new ApprovalRoutingError(`the traveller ${trip.ownerId} is not a member of this organisation.`);
  if (!isActive(owner)) throw new ApprovalRoutingError(`the traveller ${trip.ownerId} is deactivated.`);
  return owner;
}

export type ApproverRole = "manager" | "dept-head" | "cfo";

/**
 * Who holds an approval role for a traveller: the direct manager, or the
 * configured approver for travellers without one; the department head
 * configured for the traveller's department, else the organisation's; the
 * configured finance approver. Used by route resolution, the route_approval
 * tool and trips saved before approval workflows. Call inside db.tx (the
 * policy may be backfilled).
 */
export function approverForRole(traveller: User, role: ApproverRole): User {
  const policy = requirePolicy(traveller.orgId);
  switch (role) {
    case "manager":
      return traveller.managerId
        ? requireActiveMember(traveller.orgId, traveller.managerId, `manager of ${traveller.id}`)
        : requireActiveMember(traveller.orgId, policy.noManagerApproverId, "approver for travellers without a manager");
    case "dept-head":
      return requireActiveMember(traveller.orgId, policy.departmentHeads[traveller.department] ?? policy.departmentHeadId,
        `department head for ${traveller.department}`);
    case "cfo":
      return requireActiveMember(traveller.orgId, policy.financeApproverId, "finance approver");
  }
}

export function dualApprovalTriggered(policy: OrgApprovalPolicy, trip: Trip): boolean {
  const total = trip.bookings.reduce((sum, booking) => sum + (Number.isFinite(booking.amountZar) ? booking.amountZar : 0), 0) || trip.totalZar || 0;
  const { minTotalZar, minTravellers } = policy.dualApproval;
  return (minTotalZar !== null && total >= minTotalZar) ||
    (minTravellers !== null && trip.travellerIds.length >= minTravellers);
}

export interface ResolvedRoute {
  kind: "self" | "single" | "dual";
  selfCapZar?: number;
  steps: Array<{ key: "policy-auto" | "self-confirm" | "approve" | "finance-approve"; actorId: string; roleLabel: string }>;
}

/**
 * Decide the route for a trip from its current contents and the
 * organisation's current settings. A requested "single" becomes "dual" when
 * a configured trigger matches. With real sign-in (SAFIRI_AUTH_MODE=required)
 * nobody may be resolved as approver of their own trip; demonstration
 * sign-in keeps the presentation behaviour.
 */
export function resolveApprovalRoute(trip: Trip, requested: "self" | "single" | "dual"): ResolvedRoute {
  const policy = requirePolicy(trip.orgId);
  const owner = requireTripOwner(trip);
  if (requested === "self") {
    return {
      kind: "self",
      selfCapZar: policy.selfServiceCapZar,
      steps: [
        { key: "policy-auto", actorId: "Approval-01", roleLabel: "Automatic policy check" },
        { key: "self-confirm", actorId: owner.id, roleLabel: "Traveller" },
      ],
    };
  }
  const route: ResolvedRoute = requested === "dual" || dualApprovalTriggered(policy, trip)
    ? {
      kind: "dual",
      steps: [
        { key: "approve", actorId: approverForRole(owner, "dept-head").id, roleLabel: "Department head" },
        { key: "finance-approve", actorId: approverForRole(owner, "cfo").id, roleLabel: "CFO" },
      ],
    }
    : { kind: "single", steps: [{ key: "approve", actorId: approverForRole(owner, "manager").id, roleLabel: "Manager" }] };
  if (getAuthMode() === "required") {
    const own = route.steps.find((step) => step.actorId === owner.id);
    if (own) throw new ApprovalRoutingError(`the ${own.roleLabel.toLowerCase()} resolved for this trip is the traveller ${owner.id}, and nobody may approve their own trip.`);
  }
  return route;
}

/** Self-service allowance for a trip: the one recorded on its route, else the organisation's. */
export function selfServiceCapFor(trip: Trip): number {
  return trip.approvalWorkflow?.selfCapZar ?? requirePolicy(trip.orgId).selfServiceCapZar;
}
