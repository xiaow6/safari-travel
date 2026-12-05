/**
 * POST /api/expenses/allowances — a claim line without a receipt.
 *   { tripId, kind: "per-diem", dates?: ["YYYY-MM-DD", …], region?: "domestic" | "international", description? }
 *     dates default to every day of the trip (none after today); region
 *     defaults to the destination's (South Africa = domestic).
 *   { tripId, kind: "mileage", date, distanceKm, route, vehicle, description? }
 * The amount comes from the organisation's rates (GET /api/admin/allowances);
 * 409 code "no_rate" when none is set for a day. No VAT is claimable.
 * Same access and open-claim rules as adding a receipt. Remove a line with
 * DELETE /api/expenses/receipts/{id}; to change one, remove and add again.
 */
import { refreshExpenseNarrative } from "@/lib/pipeline/runner";
import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, canViewTrip, forbidden, orgTrip, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canEnterReceipts } from "@/lib/expenses/access";
import { addMileage, addPerDiem, ALLOWANCE_NOTICE } from "@/lib/expenses/allowances";
import { EntryError, publicReceipt } from "@/lib/expenses/entry";
import { entryErrorResponse, json } from "@/lib/expenses/http";
import { queueItem } from "@/lib/expenses/queue";

export const runtime = "nodejs";

const FIELDS: Record<string, string[]> = {
  "per-diem": ["dates", "region", "description"],
  mileage: ["date", "distanceKm", "route", "vehicle", "description"],
};

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new EntryError("Request body must be a JSON object.", 400);
    const kind = body.kind;
    if (kind !== "per-diem" && kind !== "mileage") throw new EntryError("kind must be per-diem or mileage.", 400, "kind");
    const extra = Object.keys(body).find((key) => !["tripId", "kind", "actorId", ...FIELDS[kind]].includes(key));
    if (extra) throw new EntryError(`Unknown field: ${extra}.`, 400, extra);
    if (typeof body.tripId !== "string" || !body.tripId || body.tripId.length > 100) throw new EntryError("tripId required.", 400, "tripId");
    const trip = ctx.required ? orgTrip(ctx.user, body.tripId) : db.state.trips.find((candidate) => candidate.id === body.tripId);
    if (!trip || (ctx.required && !canViewTrip(ctx.user, trip))) return json({ error: "claim not found" }, 404);
    if (ctx.required && !canEnterReceipts(ctx.user, trip)) return forbidden("Only the claim's owner, finance or an administrator can add allowances.");
    const actorId = actorIdFor(ctx, body.actorId) ?? trip.ownerId;
    const tripId = trip.id;
    const result = await db.tx(async () => {
      const current = db.state.trips.find((candidate) => candidate.id === tripId);
      if (!current) throw new EntryError("claim not found", 404);
      const added = kind === "per-diem" ? addPerDiem(current, body, actorId) : { ...addMileage(current, body, actorId), rechecked: [] as string[] };
      await refreshExpenseNarrative(current, actorId);
      return added;
    });
    const current = db.state.trips.find((candidate) => candidate.id === tripId);
    return json({
      receipt: publicReceipt(result.line), item: queueItem(result.line), tripTotalZar: current?.totalZar ?? null,
      rechecked: result.rechecked, notice: ALLOWANCE_NOTICE,
    }, 201);
  } catch (error) {
    const response = entryErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
