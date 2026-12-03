/**
 * Organisation-level approval routing: who decides a booking and when two
 * decisions are needed. The direct manager comes from User.managerId; the
 * rest comes from Organization.approvalPolicy. Nothing here falls back to a
 * fixed person: an approver that cannot be resolved refuses the route.
 */
import { appendAudit, db } from "../db/store";
import type { OrgApprovalPolicy, Organization, Trip, User } from "../db/schema";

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

/** An approver must be an active person of the trip's organisation. */
function requireApprover(orgId: string, userId: string | null | undefined, what: string): User {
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

/** Decide the route for a trip from the organisation's current settings. */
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
  if (requested === "dual" || dualApprovalTriggered(policy, trip)) {
    const headId = policy.departmentHeads[owner.department] ?? policy.departmentHeadId;
    const head = requireApprover(trip.orgId, headId, `department head for ${owner.department}`);
    const finance = requireApprover(trip.orgId, policy.financeApproverId, "finance approver");
    return {
      kind: "dual",
      steps: [
        { key: "approve", actorId: head.id, roleLabel: "Department head" },
        { key: "finance-approve", actorId: finance.id, roleLabel: "CFO" },
      ],
    };
  }
  const manager = owner.managerId
    ? requireApprover(trip.orgId, owner.managerId, `manager of ${owner.id}`)
    : requireApprover(trip.orgId, policy.noManagerApproverId, `approver for travellers without a manager`);
  return { kind: "single", steps: [{ key: "approve", actorId: manager.id, roleLabel: "Manager" }] };
}
