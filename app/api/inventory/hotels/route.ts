/**
 * GET /api/inventory/hotels?city=CPT&nights=2&rooms=3&checkIn=2026-09-22
 *
 * `checkIn` defaults to one week after the business date; `checkOut`
 * defaults to checkIn + nights.
 *
 * Each result carries `destination`: the organisation's restricted-destination
 * row for where it goes (null when none), with `note` and `advisory`.
 *
 * Optional `tripId`: each result gets `policy` for that trip's traveller (the
 * cart it would produce), and the offers are recorded as issued to the trip,
 * which required sign-in mode needs before the cart accepts them. A search
 * with a trip needs the right to operate that trip (403 otherwise; 404 when
 * the trip cannot be seen). Without a
 * trip, `policy` is for the signed-in user (required mode) or null (demo).
 *
 * Thin wrapper around the search_hotels tool.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { callTool } from "@/lib/agents/tools";
import { defaultTravelDate } from "@/lib/travel/time";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const url = new URL(req.url);
  const city = (url.searchParams.get("city") ?? "").toUpperCase();
  const nights = Math.max(1, Number(url.searchParams.get("nights") ?? "1"));
  const rooms = Math.max(1, Number(url.searchParams.get("rooms") ?? "1"));
  const checkIn = url.searchParams.get("checkIn") ?? defaultTravelDate();
  const checkOut = url.searchParams.get("checkOut") ?? undefined;
  if (!city) {
    return new Response(JSON.stringify({ error: "city required" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  const tripId = url.searchParams.get("tripId") ?? undefined;
  if (tripId) {
    // Recording offers as issued to the trip changes it: operating rights, not just reading.
    const denied = tripAccessDenied(ctx, tripId, { operate: true });
    if (denied) return denied;
  }
  const args = { city, nights, rooms, checkIn, ...(checkOut ? { checkOut } : {}), ...(!tripId && ctx.required ? { travellerId: ctx.user.id } : {}) };
  const actorId = ctx.required ? ctx.user.id : "anon";
  // With a trip the search records the offers it issued, so it runs in a transaction.
  const res = tripId
    ? await db.tx(() => callTool("search_hotels", args, { actorId, tripId }))
    : await callTool("search_hotels", args, { actorId });
  return Response.json(res.ok ? res.result : { error: res.error });
}
