/**
 * GET   /api/admin/approval-digest[?preview={userId}]
 *       → { settings { enabled, hour, timeZone, updatedAt, updatedBy },
 *           preview: { recipientId, subject, paragraphs[], approvals[], prices[], overdue, link } | null }
 *       preview shows what that approver's digest would say now (null: nothing waits).
 * PATCH /api/admin/approval-digest { enabled?, hour? (0–23, South African time), updatedAt? }
 *       → { settings, changed[] }; 409 settings_changed { current }.
 * The daily e-mail to approvers of what waits for them, sent through the
 * outbox by the approval timer. Off by default. Administrators only; audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin, findOrgUser } from "@/lib/auth/admin";
import { digestFor, digestSettings, updateDigestSettings } from "@/lib/org/digest";
import { errorResponse } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const previewId = new URL(req.url).searchParams.get("preview");
  let preview = null;
  if (previewId) {
    const user = findOrgUser(admin.orgId, previewId);
    if (!user) return json({ error: "user not found" }, 404);
    preview = digestFor(user, new Date());
  }
  return json({ settings: digestSettings(admin.orgId), preview });
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  try {
    return json(await db.tx(() => updateDigestSettings(admin, body)));
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
