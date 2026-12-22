/**
 * POST /api/travel-desk/trips/{id}/items/{legKey}/price-decision
 *   { decision: "approve" | "decline", note? (required to decline) }
 * The approver decides a price the desk paid above the tolerance. Only the
 * approver the review waits for (403 otherwise, and 403 own_price for a price
 * they recorded themselves); 409 no_review when nothing waits. A decline
 * e-mails the desk person who recorded it.
 * → { item, fulfilment }
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { readObject } from "@/lib/auth/admin";
import { canSeeFulfilment, decidePrice, tripFulfilmentView } from "@/lib/org/fulfilment";
import { errorResponse, json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  ensureBooted();
  const user = requireSignedIn(req, "Price decisions");
  if (user instanceof Response) return user;
  const { id, key } = await params;
  const trip = db.state.trips.find((candidate) => candidate.id === id);
  const waits = trip?.fulfilment?.items.some((item) => item.legKey === key && item.priceReview?.approverId === user.id);
  if (!trip || trip.orgId !== user.orgId || (!canSeeFulfilment(user, trip) && !waits)) return json({ error: "trip not found" }, 404);
  const body = await readObject(req);
  if (body instanceof Response) return body;
  const extra = Object.keys(body).find((name) => name !== "decision" && name !== "note");
  if (extra) return json({ error: `Unknown field "${extra}".`, field: extra }, 400);
  try {
    await db.tx(() => decidePrice(user, trip, key, body.decision, body.note));
    const fulfilment = tripFulfilmentView(user, trip);
    return json({ item: fulfilment.items.find((item) => item.legKey === key), fulfilment });
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
