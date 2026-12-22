/**
 * POST /api/travel-desk/trips/{id}/items/{legKey}/issue
 * Marks one booked leg issued. Needs the supplier's reference, the price
 * paid, an e-ticket for flights, and no price review waiting or declined
 * (409 incomplete / price_review_pending / price_declined, with missing[] in
 * words). When every current leg is issued, the owner and travellers get an
 * e-mail (completed: true).
 * → { completed, item, fulfilment }. Travel desk and administrators.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { forbidden } from "@/lib/auth/access";
import { isTravelDesk, issueItem, tripFulfilmentView } from "@/lib/org/fulfilment";
import { errorResponse, json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  ensureBooted();
  const user = requireSignedIn(req, "The travel desk");
  if (user instanceof Response) return user;
  if (!isTravelDesk(user)) return forbidden("Travel desk access required.");
  const { id, key } = await params;
  const trip = db.state.trips.find((candidate) => candidate.id === id && candidate.orgId === user.orgId);
  if (!trip) return json({ error: "trip not found" }, 404);
  try {
    const { completed } = await db.tx(() => issueItem(user, trip, key));
    const fulfilment = tripFulfilmentView(user, trip);
    return json({ completed, item: fulfilment.items.find((item) => item.legKey === key), fulfilment });
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
