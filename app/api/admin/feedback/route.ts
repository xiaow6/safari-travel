/**
 * GET /api/admin/feedback[?state=open|handled|all][&q=][&page=][&pageSize=≤200]
 * → { notes: [{ id, userId, userName, page, text, tripId, at, handled,
 *     handledAt, handledBy, handledByName, handledNote }], page, pageSize,
 *     total, counts { open, handled } } — newest first; default open notes.
 * Administrators only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { json, requireAdmin } from "@/lib/auth/admin";
import { listFeedback } from "@/lib/org/feedback";
import { errorResponse } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  try {
    return json(listFeedback(admin, new URL(req.url).searchParams));
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
