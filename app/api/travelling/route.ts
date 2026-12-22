/**
 * GET /api/travelling[?date=YYYY-MM-DD | ?from=&to=][&q=][&status=all|booked]
 * Who is away on a day (default today) or in a period (at most 92 days).
 * → { from, to, scope: "organisation" | "reports", people, trips,
 *     travellers: [{ userId, name, department, tripId, origin, originName,
 *     destination, destinationName, startDate, endDate, bookingStatus
 *     ("awaiting-approval" | "approved" | "booked" | "issued" | "completed"),
 *     isOwner, ownerName }] }
 * Administrators, finance, travel managers and the travel desk see the
 * organisation; managers, directors and executives their reporting line and
 * the trips they approved; others 403. No amounts, no profile values.
 * Required sign-in only. See lib/org/travelling.ts.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { parseTravellingQuery, whoIsTravelling } from "@/lib/org/travelling";
import { errorResponse, json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const user = requireSignedIn(req, "Who is travelling");
  if (user instanceof Response) return user;
  try {
    return json(whoIsTravelling(user, parseTravellingQuery(new URL(req.url).searchParams)));
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
