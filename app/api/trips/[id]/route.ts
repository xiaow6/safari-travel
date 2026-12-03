import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { db } from "@/lib/db/store";

export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id);
  if (denied) return denied;
  const trip = db.state.trips.find((t) => t.id === id);
  if (!trip) return new Response("not found", { status: 404 });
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
  return Response.json({ trip: { ...trip, travellers } });
}
