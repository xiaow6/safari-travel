/**
 * GET /api/inventory/flights?from=JNB&to=CPT&pax=5&cabin=eco&date=2026-09-22
 *
 * `date` (departure, YYYY-MM-DD) defaults to one week after the business date.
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
 * Thin wrapper around the search_flights tool so the human Search view
 * can browse the same inventory the AI sees.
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
  const from = (url.searchParams.get("from") ?? "").toUpperCase();
  const to = (url.searchParams.get("to") ?? "").toUpperCase();
  const pax = Math.max(1, Number(url.searchParams.get("pax") ?? "1"));
  const cabin = url.searchParams.get("cabin") ?? "eco";
  const date = url.searchParams.get("date") ?? defaultTravelDate();
  const returnDate = url.searchParams.get("returnDate") ?? undefined;
  if (!from || !to) {
    return new Response(JSON.stringify({ error: "from + to required" }), {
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
  const args = { from, to, paxCount: pax, cabin, date, ...(returnDate ? { returnDate } : {}), ...(!tripId && ctx.required ? { travellerId: ctx.user.id } : {}) };
  const actorId = ctx.required ? ctx.user.id : "anon";
  // With a trip the search records the offers it issued, so it runs in a transaction.
  const res = tripId
    ? await db.tx(() => callTool("search_flights", args, { actorId, tripId }))
    : await callTool("search_flights", args, { actorId });
  return Response.json(res.ok ? res.result : { error: res.error });
}
