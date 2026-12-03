/**
 * PUT /api/trips/{id}/cart
 * Body: { kind: "flight" | "hotel" | "ground", booking: Partial<BookingLeg> }
 *
 * Upserts a cart leg of the given kind (user picked a different fare/hotel, or
 * we're simulating a price surge). Replaces the first existing leg of that kind
 * or appends one, recomputes trip.totalZar, and returns the updated Trip.
 *
 * GET returns the current cart legs.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { appendAudit } from "@/lib/db/store";
import { vatForBookingLeg } from "@/lib/tax/vat";
import type { BookingLeg } from "@/lib/db/schema";
import { assertCartEditable } from "@/lib/pipeline/approval";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id);
  if (denied) return denied;
  const trip = db.state.trips.find((t) => t.id === id);
  if (!trip) return json({ error: "trip not found" }, 404);
  return json({ bookings: trip.bookings, totalZar: trip.totalZar });
}

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id, { operate: true });
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as {
    kind?: BookingLeg["kind"];
    booking?: Partial<BookingLeg>;
  } | null;
  if (!body?.kind || !body.booking) {
    return json({ error: "kind and booking required" }, 400);
  }
  try {
    const trip = await db.tx(() => {
      const t = db.state.trips.find((x) => x.id === id);
      if (!t) throw new Error("trip not found");
      assertCartEditable(t);
      const existingIdx = t.bookings.findIndex((b) => b.kind === body.kind);
      const prev = existingIdx >= 0 ? t.bookings[existingIdx] : undefined;
      const leg: BookingLeg = {
        kind: body.kind!,
        vendor: body.booking!.vendor ?? prev?.vendor ?? "—",
        reference: undefined,
        amountZar: Number(body.booking!.amountZar ?? prev?.amountZar ?? 0),
        vatZar: 0,
        // Picking a new leg drops any held PNR — it must be re-held at BOOK.
        status: "draft",
        metadata: body.booking!.metadata ?? prev?.metadata ?? {},
        // A hand-picked leg is still simulated inventory, but not a verified offer.
        source: "demo",
      };
      if (!Number.isFinite(leg.amountZar) || leg.amountZar <= 0) throw new Error("invalid booking amount");
      // VAT is server-owned: derived from the rule table, never taken from the client.
      const vat = vatForBookingLeg(leg, { origin: t.origin, destination: t.destination });
      leg.vatZar = vat.vatZar;
      leg.vatCategory = vat.category;
      if (existingIdx >= 0) t.bookings[existingIdx] = leg;
      else t.bookings.push(leg);
      t.totalZar = t.bookings.reduce((s, b) => s + b.amountZar, 0);
      t.updatedAt = new Date().toISOString();
      appendAudit({
        orgId: t.orgId,
        actorId: actor.required ? actor.user.id : t.ownerId,
        actorKind: "human",
        action: "cart:upsert-leg",
        subjectKind: "trip",
        subjectId: t.id,
        payload: { kind: leg.kind, amountZar: leg.amountZar, newTotalZar: t.totalZar },
      });
      return t;
    });
    return json({ trip });
  } catch (e) {
    const message = (e as Error).message;
    return json({ error: message }, /not allowed/.test(message) ? 409 : /invalid/.test(message) ? 400 : /not found/.test(message) ? 404 : 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
