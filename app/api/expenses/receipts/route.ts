/**
 * POST /api/expenses/receipts
 *   application/json: { tripId, vendor, date, amount, currency, amountZar?, category, vatZar?, invoice?, description? }
 *   multipart/form-data: "data" = that JSON, "file" = PDF / JPEG / PNG (≤ 5 MB), optional
 * amountZar: for a foreign currency, the rand amount charged. Left out, it is
 * taken from the organisation's reference rates (400 field amountZar when
 * there is no rate for that currency within 7 days before the receipt date);
 * the receipt then records fx { source: "table" | "typed", rate, rateDate,
 * tableRate, tableRateDate }. GET /api/expenses/fx-rate gives the prefill.
 * Adds a manually entered receipt to an open expense claim (match or resolve
 * stage). The receipt is screened by the audit rules at once. No OCR: the
 * response says entry is manual.
 * Who: the claim's owner or delegate, finance or an administrator of the
 * same organisation.
 */
import { refreshExpenseNarrative } from "@/lib/pipeline/runner";
import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, canViewTrip, forbidden, orgTrip, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canEnterReceipts } from "@/lib/expenses/access";
import { addReceipt, assertClaimOpenForAdd, checkFile, ENTRY_MODE, EntryError, publicReceipt, unknownField, validateFields } from "@/lib/expenses/entry";
import { entryErrorResponse, json, readEntryRequest } from "@/lib/expenses/http";
import { queueItem } from "@/lib/expenses/queue";
import { receiptFileStore } from "@/lib/expenses/storage";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  let key: string | null = null;
  try {
    const { body, file } = await readEntryRequest(req);
    const extra = unknownField(body, ["tripId", "actorId"]);
    if (extra) throw new EntryError(`Unknown field: ${extra}.`, 400, extra);
    if (typeof body.tripId !== "string" || !body.tripId || body.tripId.length > 100) throw new EntryError("tripId required.", 400, "tripId");
    const trip = ctx.required ? orgTrip(ctx.user, body.tripId) : db.state.trips.find((candidate) => candidate.id === body.tripId);
    if (!trip || (ctx.required && !canViewTrip(ctx.user, trip))) return json({ error: "claim not found" }, 404);
    if (ctx.required && !canEnterReceipts(ctx.user, trip)) return forbidden("Only the claim's owner, finance or an administrator can add receipts.");
    assertClaimOpenForAdd(trip);
    const fields = validateFields(body, trip.orgId);
    const checked = file ? await checkFile(file) : null;
    const actorId = actorIdFor(ctx, body.actorId) ?? trip.ownerId;
    if (checked) key = await receiptFileStore().put(checked.bytes);
    const tripId = trip.id;
    const receipt = await db.tx(async () => {
      const current = db.state.trips.find((candidate) => candidate.id === tripId);
      if (!current) throw new EntryError("claim not found", 404);
      const added = addReceipt(current, fields, checked && key
        ? { key, name: checked.name, contentType: checked.contentType, size: checked.size, sha256: checked.sha256 }
        : null, actorId);
      await refreshExpenseNarrative(current, actorId);
      return added;
    });
    key = null;
    const current = db.state.trips.find((candidate) => candidate.id === tripId);
    return json({ receipt: publicReceipt(receipt), item: queueItem(receipt), tripTotalZar: current?.totalZar ?? null, entry: ENTRY_MODE }, 201);
  } catch (error) {
    if (key) await receiptFileStore().delete(key).catch(() => undefined);
    const response = entryErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
