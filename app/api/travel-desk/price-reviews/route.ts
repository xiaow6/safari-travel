/**
 * GET /api/travel-desk/price-reviews → { reviews: [{ tripId, legKey, kind,
 *   vendor, destination, startDate, endDate, ownerName, approvedZar, paidZar,
 *   currency, amount, differenceZar, differencePercent, requestedAt,
 *   recordedByName }] }
 * Prices the travel desk paid above the tolerance that wait for the signed-in
 * approver, oldest first. Empty for everyone else. Required sign-in only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { priceReviewsFor } from "@/lib/org/fulfilment";
import { json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const user = requireSignedIn(req, "Price reviews");
  if (user instanceof Response) return user;
  return json({ reviews: priceReviewsFor(user) });
}
