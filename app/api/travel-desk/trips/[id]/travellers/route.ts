/**
 * GET /api/travel-desk/trips/{id}/travellers
 * → { tripId, incomplete, travellers: [{ travellerId, name,
 *     nameOnDocument { givenNames, surname } | null, dateOfBirth (YYYY-MM-DD) | null,
 *     document { type, number, numberMasked, country, expiresOn, validForTrip } | null,
 *     nationality, loyalty [{ airline, number }], seatPreference, mealPreference,
 *     incomplete, missing [MissingItem], missingWords [string], unreadable [field] }] }
 * The identities the travel desk tickets with. Only people holding the
 * travel-desk permission (403 travel_desk_permission otherwise, administrators
 * included); 404 for another organisation's trip; 503 data_key_missing.
 * Each traveller read is audited (profile:read, values masked). Required sign-in only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { deskTravellers } from "@/lib/org/desk-identity";
import { errorResponse, json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const user = requireSignedIn(req, "The travel desk");
  if (user instanceof Response) return user;
  const { id } = await params;
  const trip = db.state.trips.find((candidate) => candidate.id === id && candidate.orgId === user.orgId);
  if (!trip) return json({ error: "trip not found" }, 404);
  try {
    return json(await db.tx(() => deskTravellers(user, trip)));
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
