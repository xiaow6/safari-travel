/**
 * POST /api/admin/users/{id}/deactivate
 * The person can no longer sign in; their sessions and unused setup links end
 * now. Trips, approvals and audit history are kept. Refused (409) when it
 * would leave the organisation without an active administrator.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { revokeUserSessions } from "@/lib/auth/session";
import { revokeSetupTokens } from "@/lib/auth/setup-token";
import {
  auditAdmin, conflict, findOrgUser, json, readObject, requireAdmin, badRequest, unknownKey,
  userNotFound, wouldRemoveLastAdmin,
} from "@/lib/auth/admin";
import { adminUserRow as adminUserView } from "@/lib/org/identity";
import { approvalPolicyFor } from "@/lib/org/approval-policy";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, []);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);

  return db.tx(() => {
    const user = findOrgUser(admin.orgId, id);
    if (!user) return userNotFound();
    if (user.deactivatedAt) return conflict("This user is already deactivated.", "already_deactivated");
    if (wouldRemoveLastAdmin(user)) {
      return conflict("This change would leave the organisation without an active administrator.", "last_admin");
    }
    user.deactivatedAt = new Date().toISOString();
    revokeUserSessions(user.id);
    revokeSetupTokens(user.id);
    auditAdmin(admin, "admin:user:deactivate", "user", user.id, { sessionsRevoked: true });

    // Not blocking (someone leaving must be removable at once), but routes
    // that name this person now refuse until an administrator updates them.
    const policy = approvalPolicyFor(admin.orgId);
    const approvalSettings = policy ? [
      ...(policy.noManagerApproverId === user.id ? ["noManagerApproverId"] : []),
      ...(policy.departmentHeadId === user.id ? ["departmentHeadId"] : []),
      ...(policy.financeApproverId === user.id ? ["financeApproverId"] : []),
      ...Object.entries(policy.departmentHeads).filter(([, headId]) => headId === user.id).map(([department]) => `departmentHeads.${department}`),
    ] : [];
    const directReports = db.state.users.filter((candidate) => candidate.orgId === admin.orgId && candidate.managerId === user.id && !candidate.deactivatedAt).map((candidate) => candidate.id);
    const pendingApprovals = db.state.trips.filter((trip) => trip.orgId === admin.orgId &&
      trip.approvalWorkflow?.steps.some((step) => step.key === trip.stage && step.actorId === user.id)).map((trip) => trip.id);
    return json({ user: adminUserView(user), warnings: { approvalSettings, directReports, pendingApprovals } });
  });
}
