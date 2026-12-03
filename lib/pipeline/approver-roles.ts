/**
 * Who holds an approval role for a traveller, from the organisation's
 * approval settings (lib/org/approval-policy.ts) and the traveller's manager.
 *
 * Used where no approval workflow record names the approver: the
 * route_approval agent tool and trips saved before approval workflows
 * existed. The same rules as resolveApprovalRoute: the direct manager, or the
 * configured approver for travellers without one; the department head
 * configured for the traveller's department, else the organisation's; the
 * configured finance approver. Nothing falls back to a fixed person: an
 * unresolvable role throws ApprovalRoutingError.
 */
import type { User } from "../db/schema";
import { ApprovalRoutingError, approvalPolicyFor, isActive, orgMember } from "../org/approval-policy";

export type ApproverRole = "manager" | "dept-head" | "cfo";

function activeMember(orgId: string, userId: string | null | undefined, what: string): User {
  if (!userId) throw new ApprovalRoutingError(`no ${what} is configured.`);
  const user = orgMember(orgId, userId);
  if (!user) throw new ApprovalRoutingError(`the ${what} (${userId}) is not a member of this organisation.`);
  if (!isActive(user)) throw new ApprovalRoutingError(`the ${what} (${userId}) is deactivated.`);
  return user;
}

/** The approver for `role` on behalf of `traveller`. Call inside db.tx (the policy may be backfilled). */
export function approverForRole(traveller: User, role: ApproverRole): User {
  const policy = approvalPolicyFor(traveller.orgId);
  if (!policy) throw new ApprovalRoutingError(`organisation ${traveller.orgId} has no approval settings.`);
  switch (role) {
    case "manager":
      return traveller.managerId
        ? activeMember(traveller.orgId, traveller.managerId, `manager of ${traveller.id}`)
        : activeMember(traveller.orgId, policy.noManagerApproverId, "approver for travellers without a manager");
    case "dept-head":
      return activeMember(traveller.orgId, policy.departmentHeads[traveller.department] ?? policy.departmentHeadId,
        `department head for ${traveller.department}`);
    case "cfo":
      return activeMember(traveller.orgId, policy.financeApproverId, "finance approver");
  }
}
