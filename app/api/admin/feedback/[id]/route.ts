/**
 * PATCH /api/admin/feedback/{id} { handled: boolean, note? (≤ 500) }
 * → { note } — marks a note handled (with an optional reply note) or open again.
 * Administrators of the note's organisation; audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { markFeedback } from "@/lib/org/feedback";
import { errorResponse } from "@/lib/org/http";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { id } = await params;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  try {
    return json({ note: await db.tx(() => markFeedback(admin, id, body)) });
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
