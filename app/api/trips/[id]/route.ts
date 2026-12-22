import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { isLimitedView, tripViewFor } from "@/lib/auth/trip-view";
import { db } from "@/lib/db/store";
import type { Trip } from "@/lib/db/schema";
import { previewApprovalRoute } from "@/lib/pipeline/approval";
import { approvalDue } from "@/lib/pipeline/runner";

export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id, { traveller: true });
  if (denied) return denied;
  const trip = db.state.trips.find((t) => t.id === id);
  if (!trip) return new Response("not found", { status: 404 });
  const view = tripViewFor(actor, trip);
  if (isLimitedView(view)) return Response.json({ trip: view });
  return Response.json(fullTripBody(view));
}

/** Everything an entitled reader sees: the stored trip plus display enrichment. */
function fullTripBody(trip: Trip) {
  // Enrich with traveller user records so the BookingCart view can show
  // per-traveller info status (passport on file, dietary, etc.) for group
  // bookings without an extra round-trip.
  const travellers = trip.travellerIds
    .map((tid) => db.state.users.find((u) => u.id === tid))
    .filter(Boolean)
    .map((u) => ({
      id: u!.id,
      firstName: u!.firstName,
      lastName: u!.lastName,
      department: u!.department,
      tier: u!.tier,
      hasPassport: Boolean(u!.passportEnc),
    }));
  // While the trip is a draft, show who would decide it if submitted now.
  // Display only: the route is resolved (and authorises) at submission.
  const org = db.state.organizations.find((candidate) => candidate.id === trip.orgId);
  const approvalPreview = trip.pipeline !== "expense" && (trip.stage ?? "plan") === "plan" && trip.approvalWorkflow && org?.approvalPolicy
    ? previewApprovalRoute(trip)
    : undefined;
  // The requester by name (R2): the owner need not be one of the travellers.
  const owner = db.state.users.find((u) => u.id === trip.ownerId && u.orgId === trip.orgId);
  const ownerName = owner ? `${owner.firstName} ${owner.lastName}` : null;
  // When the decision the trip waits for is due (R4); null when nothing waits.
  const due = trip.pipeline !== "expense" ? approvalDue(trip) : null;
  return { trip: { ...trip, travellers, ownerName, approvalDue: due }, ...(approvalPreview ? { approvalPreview } : {}) };
}
