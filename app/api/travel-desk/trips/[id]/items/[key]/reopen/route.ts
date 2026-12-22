/**
 * POST /api/travel-desk/trips/{id}/items/{legKey}/reopen { reason }
 * Takes an issued leg back to open (wrong reference, replaced ticket); the
 * trip is no longer fully issued. Audited with the reason.
 * → { item, fulfilment }. Travel desk and administrators.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { forbidden } from "@/lib/auth/access";
import { readObject } from "@/lib/auth/admin";
import { isTravelDesk, reopenItem, tripFulfilmentView } from "@/lib/org/fulfilment";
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
  const body = await readObject(req);
  if (body instanceof Response) return body;
  try {
    await db.tx(() => reopenItem(user, trip, key, body.reason));
    const fulfilment = tripFulfilmentView(user, trip);
    return json({ item: fulfilment.items.find((item) => item.legKey === key), fulfilment });
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
