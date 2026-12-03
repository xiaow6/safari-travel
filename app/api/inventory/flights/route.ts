/**
 * GET /api/inventory/flights?from=JNB&to=CPT&pax=5&cabin=eco
 *
 * Thin wrapper around the search_flights tool so the human Search view
 * can browse the same inventory the AI sees.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor } from "@/lib/auth/access";
import { callTool } from "@/lib/agents/tools";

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
  if (!from || !to) {
    return new Response(JSON.stringify({ error: "from + to required" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  const res = await callTool("search_flights", { from, to, paxCount: pax, cabin }, { actorId: ctx.required ? ctx.user.id : "anon" });
  return Response.json(res.ok ? res.result : { error: res.error });
}
