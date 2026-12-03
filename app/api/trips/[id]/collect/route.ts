/**
 * Group info collection (PRD §12 Q8) — organizer side.
 *
 * POST /api/trips/{id}/collect  → opens one share session per traveller
 *                                  missing a passport (idempotent).
 * GET  /api/trips/{id}/collect  → live progress for the organizer dashboard.
 *
 * Each session carries a per-traveller `path` (/collect/{token}); the client
 * turns it into a full URL + QR for the traveller's phone.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { ensureSessions, sessionsForTrip } from "@/lib/collect/sessions";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const { id } = await ctx.params;
  try {
    const trip = await db.tx(() => {
      const t = db.state.trips.find((x) => x.id === id);
      if (!t) throw new Error("trip not found");
      return ensureSessions(t);
    });
    return json({ sessions: enrich(trip) });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const { id } = await ctx.params;
  const trip = db.state.trips.find((t) => t.id === id);
  if (!trip) return json({ error: "trip not found" }, 404);
  const sessions = enrich(sessionsForTrip(id));
  const collected = sessions.filter((s) => s.status === "collected").length;
  return json({ sessions, collected, total: sessions.length });
}

function enrich(sessions: ReturnType<typeof sessionsForTrip>) {
  return sessions.map((s) => {
    const u = db.state.users.find((x) => x.id === s.travellerId);
    return {
      token: s.token,
      travellerId: s.travellerId,
      name: u ? `${u.firstName} ${u.lastName}` : s.travellerId,
      firstName: u?.firstName,
      department: u?.department,
      status: s.status,
      path: `/collect/${s.token}`,
      updatedAt: s.updatedAt,
    };
  });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
