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
 * stage). The receipt is screened by the audit rules at once. The details
 * are always the person's: a receipt reader only suggests them first
 * (POST /api/expenses/receipts/read). With `readFromFile: true` and the same
 * file, the receipt records per field whether the saved value was read,
 * corrected or typed (receipt.entry).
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
import { entrySources, readingForEntry } from "@/lib/providers/receipt-reading";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  let key: string | null = null;
  try {
    const { body, file } = await readEntryRequest(req);
    const extra = unknownField(body, ["tripId", "actorId", "readFromFile"]);
    if (extra) throw new EntryError(`Unknown field: ${extra}.`, 400, extra);
    if (typeof body.tripId !== "string" || !body.tripId || body.tripId.length > 100) throw new EntryError("tripId required.", 400, "tripId");
    const trip = ctx.required ? orgTrip(ctx.user, body.tripId) : db.state.trips.find((candidate) => candidate.id === body.tripId);
    if (!trip || (ctx.required && !canViewTrip(ctx.user, trip))) return json({ error: "claim not found" }, 404);
    if (ctx.required && !canEnterReceipts(ctx.user, trip)) return forbidden("Only the claim's owner, finance or an administrator can add receipts.");
    assertClaimOpenForAdd(trip);
    if (body.readFromFile !== undefined && typeof body.readFromFile !== "boolean") throw new EntryError("readFromFile must be true or false.", 400, "readFromFile");
    const { readFromFile, ...entered } = body;
    const fields = validateFields(entered, trip.orgId);
    const checked = file ? await checkFile(file) : null;
    if (readFromFile && !checked) throw new EntryError('readFromFile needs the document as "file".', 400, "file");
    const reading = readFromFile && checked
      ? await readingForEntry({ bytes: checked.bytes, contentType: checked.contentType, sha256: checked.sha256, name: checked.name, orgId: trip.orgId })
      : null;
    const entry = reading
      ? { ...entrySources(reading, { vendor: fields.vendor, date: fields.date, amount: fields.amount, currency: fields.currency, vatZar: fields.vatZar, invoiceKind: fields.invoice?.kind }), readAt: new Date().toISOString() }
      : undefined;
    const actorId = actorIdFor(ctx, body.actorId) ?? trip.ownerId;
    if (checked) key = await receiptFileStore().put(checked.bytes);
    const tripId = trip.id;
    const receipt = await db.tx(async () => {
      const current = db.state.trips.find((candidate) => candidate.id === tripId);
      if (!current) throw new EntryError("claim not found", 404);
      const added = addReceipt(current, fields, checked && key
        ? { key, name: checked.name, contentType: checked.contentType, size: checked.size, sha256: checked.sha256 }
        : null, actorId, entry);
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
