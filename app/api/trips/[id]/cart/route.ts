/**
 * PUT /api/trips/{id}/cart
 * Body: { kind: "flight" | "hotel" | "ground", booking: Partial<BookingLeg> & { offerId? } }
 *
 * Required sign-in mode: `booking.offerId` must name an unexpired offer the
 * server issued for this trip (search_flights / search_hotels, or
 * /api/inventory/* with ?tripId=). Amount, supplier, schedule and VAT come from
 * that offer; any amount, vendor or metadata in the body is ignored. An offer
 * that was not issued, is unknown or has expired → 409 with `code` and a
 * prompt to search again. The offer replaces the flight on the same route (or
 * the hotel); otherwise it is added.
 *
 * Demo mode (DEMO ONLY): the leg is taken from the body as before, so the
 * guided scenarios and the "simulate price rise" control keep working. The
 * leg is marked source "demo" and carries no offerId.
 *
 * GET returns the current cart legs.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { appendAudit } from "@/lib/db/store";
import { vatForBookingLeg } from "@/lib/tax/vat";
import type { BookingLeg, Trip } from "@/lib/db/schema";
import { assertCartEditable } from "@/lib/pipeline/approval";
import { resolveIssuedOffer } from "@/lib/providers/issued";
import { legFromOffer } from "@/lib/providers/offer-legs";
import { refreshTripPolicy } from "@/lib/policy/state";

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
  if (actor.required) return putServerOffer(id, body.kind, body.booking.offerId, actor.user.id);
  // DEMO ONLY: client-described leg (guided scenarios, simulated price rise).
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
      refreshTripPolicy(t);
      t.updatedAt = new Date().toISOString();
      appendAudit({
        orgId: t.orgId,
        actorId: t.ownerId,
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

/** Required mode: the leg is the server's quote for an issued, unexpired offer. */
async function putServerOffer(tripId: string, kind: BookingLeg["kind"], offerId: unknown, actorId: string) {
  if (kind !== "flight" && kind !== "hotel") {
    return json({ error: `${kind} legs have no server offers and cannot be changed here.`, code: "offer_not_quotable" }, 409);
  }
  if (typeof offerId !== "string" || !offerId) {
    return json({ error: "booking.offerId is required: choose an offer from flight or hotel search.", code: "offer_id_required" }, 400);
  }
  try {
    const result = await db.tx(async (): Promise<{ trip: Trip } | { conflict: { code: string; message: string } }> => {
      const t = db.state.trips.find((x) => x.id === tripId);
      if (!t) throw new Error("trip not found");
      assertCartEditable(t);
      const check = await resolveIssuedOffer(t, offerId);
      if (!check.ok) return { conflict: check };
      if (check.found.kind !== kind) {
        return { conflict: { code: "offer_kind_mismatch", message: `Offer ${offerId} is a ${check.found.kind} offer, not a ${kind}. Search again and choose a ${kind}.` } };
      }
      const leg = legFromOffer(check.found, { origin: t.origin, destination: t.destination });
      const index = kind === "hotel"
        ? t.bookings.findIndex((b) => b.kind === "hotel")
        : t.bookings.findIndex((b) => b.kind === "flight" && b.metadata.from === leg.metadata.from && b.metadata.to === leg.metadata.to);
      const prev = index >= 0 ? t.bookings[index] : undefined;
      if (index >= 0) t.bookings[index] = leg;
      else t.bookings.push(leg);
      t.totalZar = t.bookings.reduce((s, b) => s + b.amountZar, 0);
      refreshTripPolicy(t);
      t.updatedAt = new Date().toISOString();
      appendAudit({
        orgId: t.orgId,
        actorId,
        actorKind: "human",
        action: "cart:upsert-leg",
        subjectKind: "trip",
        subjectId: t.id,
        payload: { kind, offerId, quoteExpiresAt: leg.quoteExpiresAt, amountZar: leg.amountZar, replacedOfferId: prev?.offerId ?? null, newTotalZar: t.totalZar },
      });
      return { trip: t };
    });
    if ("conflict" in result) return json({ error: result.conflict.message, code: result.conflict.code }, 409);
    return json({ trip: result.trip });
  } catch (e) {
    const message = (e as Error).message;
    return json({ error: message }, /not allowed/.test(message) ? 409 : /not found/.test(message) ? 404 : 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
