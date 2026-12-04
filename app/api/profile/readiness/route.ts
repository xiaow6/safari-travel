/**
 * GET /api/profile/readiness?tripId=…
 * For people with full access to the trip (owner or delegate, approver,
 * admin): which travellers' profiles are ready for booking and what each
 * still needs. No protected value, no document number, not even masked.
 *   { tripId, ready, travellers: [{ travellerId, name, ready, missing[],
 *     seatPreference, mealPreference, frequentFlyer: [{ airline, number }] }] }
 * missing ⊂ legal-name | travel-document | document-expired | date-of-birth | nationality
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { travellersReadyForBooking } from "@/lib/profile";
import { json } from "@/lib/profile/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const tripId = new URL(req.url).searchParams.get("tripId");
  if (!tripId || tripId.length > 100) return json({ error: "tripId required." }, 400);
  const denied = tripAccessDenied(ctx, tripId);
  if (denied) return denied;
  const trip = db.state.trips.find((candidate) => candidate.id === tripId);
  if (!trip) return json({ error: "trip not found" }, 404);
  return json({ tripId, ...travellersReadyForBooking(trip) });
}
