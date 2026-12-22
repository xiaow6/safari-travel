/**
 * POST /api/feedback { page, text (3–2000 characters), tripId? }
 * → 201 { note: { id, page, text, tripId, at, ... } }
 * A pilot user's note about the app, stored for the organisation's
 * administrators (GET /api/admin/feedback). Anyone signed in; a tripId must
 * be a trip they can see. 5 notes per person in 10 minutes, 30 a day:
 * 429 rate_limited { retryAfterSeconds } with a Retry-After header.
 * Required sign-in only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { readObject } from "@/lib/auth/admin";
import { noteView, sendFeedback } from "@/lib/org/feedback";
import { FulfilmentError } from "@/lib/org/fulfilment";
import { errorResponse, json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const user = requireSignedIn(req, "Feedback");
  if (user instanceof Response) return user;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  try {
    const note = await db.tx(() => sendFeedback(user, body));
    return json({ note: noteView(note) }, 201);
  } catch (error) {
    const response = errorResponse(error);
    if (response && error instanceof FulfilmentError && error.status === 429) {
      const headers = new Headers(response.headers);
      headers.set("Retry-After", String(error.extra?.retryAfterSeconds ?? 60));
      return new Response(response.body, { status: 429, headers });
    }
    if (response) return response;
    throw error;
  }
}
