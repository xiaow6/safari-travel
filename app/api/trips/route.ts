import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, visibleTrips } from "@/lib/auth/access";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  return Response.json({ trips: visibleTrips(ctx) });
}
