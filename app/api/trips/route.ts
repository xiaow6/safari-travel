import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";

export const runtime = "nodejs";

export async function GET() {
  ensureBooted();
  return Response.json({ trips: db.state.trips });
}
