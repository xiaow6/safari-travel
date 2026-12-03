/**
 * POST /api/admin/trips/{id}/reassign  { toUserId, reason, expectedStage? }
 * Hands the decision at the trip's current approval gate (approve or
 * finance-approve) to another active person of the organisation, for
 * example when the recorded approver was deactivated. The previous approver
 * can no longer decide it. Nobody may be given their own trip. Audited with
 * the previous approver, the new approver and the reason.
 * Administrators only, SAFIRI_AUTH_MODE=required only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { badRequest, checkText, conflict, json, readObject, requireAdmin, unknownKey } from "@/lib/auth/admin";
import { ReassignmentError, reassignCurrentApprover } from "@/lib/pipeline/approval";
import { ApprovalRoutingError } from "@/lib/org/approval-policy";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await ctx.params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = unknownKey(body, ["toUserId", "reason", "expectedStage"]);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);
  if (typeof body.toUserId !== "string" || !body.toUserId || body.toUserId.length > 100) return badRequest("toUserId must be a user id.", "toUserId");
  const reason = checkText(body.reason, "reason", 500);
  if ("error" in reason) return badRequest(reason.error, "reason");
  if (body.expectedStage !== undefined && typeof body.expectedStage !== "string") return badRequest("expectedStage must be a string.", "expectedStage");

  return db.tx(() => {
    const trip = db.state.trips.find((candidate) => candidate.id === id && candidate.orgId === admin.orgId);
    if (!trip) return json({ error: "trip not found" }, 404);
    if (body.expectedStage !== undefined && body.expectedStage !== trip.stage) {
      return conflict(`The trip is now at stage "${trip.stage}", not "${body.expectedStage}".`, "stale_stage");
    }
    try {
      const result = reassignCurrentApprover(trip, body.toUserId as string, admin.id, reason.value);
      return json({ ...result, approvalWorkflow: trip.approvalWorkflow });
    } catch (error) {
      if (error instanceof ApprovalRoutingError) return badRequest("toUserId must be an active user of this organisation.", "toUserId");
      if (error instanceof ReassignmentError) {
        return error.code === "not_awaiting_approval" ? conflict(error.message, error.code) : json({ error: error.message, code: error.code, field: "toUserId" }, 400);
      }
      throw error;
    }
  });
}
