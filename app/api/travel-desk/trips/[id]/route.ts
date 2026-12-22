/**
 * GET /api/travel-desk/trips/{id} → { fulfilment: TripFulfilmentView }
 * What was issued for a booked trip, per booked leg. The desk and anyone who
 * may see the trip; amounts (approved, paid, differences, price reviews,
 * notes) only for the desk and those who see the trip in full, so a
 * traveller sees references and documents without money. 404 otherwise.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { canSeeFulfilment, tripFulfilmentView } from "@/lib/org/fulfilment";
import { json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const user = requireSignedIn(req, "The travel desk");
  if (user instanceof Response) return user;
  const { id } = await params;
  const trip = db.state.trips.find((candidate) => candidate.id === id);
  if (!trip || !canSeeFulfilment(user, trip) || (trip.pipeline ?? "booking") !== "booking") return json({ error: "trip not found" }, 404);
  return json({ fulfilment: tripFulfilmentView(user, trip) });
}
