/**
 * GET /api/inventory/hotels?city=CPT&nights=2&rooms=3&checkIn=2026-09-22
 *
 * `checkIn` defaults to one week after the business date; `checkOut`
 * defaults to checkIn + nights.
 *
 * Thin wrapper around the search_hotels tool.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor } from "@/lib/auth/access";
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
  const res = await callTool("search_hotels", { city, nights, rooms, checkIn, ...(checkOut ? { checkOut } : {}) }, { actorId: ctx.required ? ctx.user.id : "anon" });
  return Response.json(res.ok ? res.result : { error: res.error });
}
