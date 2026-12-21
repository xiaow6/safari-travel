/**
 * GET    /api/expenses/receipts/{id}  → { receipt, item }
 * PATCH  /api/expenses/receipts/{id}  JSON or multipart ("data" + optional "file");
 *        any of the receipt fields, plus removeFile: true to drop the document.
 * DELETE /api/expenses/receipts/{id}
 * Changes are allowed only while the claim is in the match stage and finance
 * has not decided the receipt; each change screens the receipt again.
 * Reading: owner or delegate, finance, administrators of the same
 * organisation; everyone else gets 404.
 */
import { refreshExpenseNarrative } from "@/lib/pipeline/runner";
import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, forbidden, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import type { Receipt, Trip } from "@/lib/db/schema";
import { canEnterReceipts, canSeeReceipt } from "@/lib/expenses/access";
import {
  assertReceiptEditable, checkFile, editReceipt, EntryError, publicReceipt, removeReceipt, unknownField, validateFields
} from "@/lib/expenses/entry";
import { entryErrorResponse, json, readEntryRequest } from "@/lib/expenses/http";
import { queueItem } from "@/lib/expenses/queue";
import { receiptFileStore } from "@/lib/expenses/storage";
import type { ActorContext } from "@/lib/auth/access";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

function find(ctx: ActorContext, id: string): { receipt: Receipt; trip: Trip } | null {
  const receipt = db.state.receipts.find((candidate) => candidate.id === id);
  if (!receipt || (ctx.required && !canSeeReceipt(ctx.user, receipt))) return null;
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  return trip ? { receipt, trip } : null;
}

const notFound = () => json({ error: "receipt not found" }, 404);

export async function GET(req: Request, { params }: Params) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const found = find(ctx, (await params).id);
  if (!found) return notFound();
  return json({ receipt: publicReceipt(found.receipt), item: queueItem(found.receipt) });
}

/** Stored values in the shape validateFields expects. */
function currentFields(receipt: Receipt): Record<string, unknown> {
  const { sample: _sample, ...invoice } = receipt.invoice ?? {};
  return {
    vendor: receipt.vendor, date: receipt.date, amount: receipt.amountOriginal ?? receipt.amountZar,
    currency: receipt.currency ?? "ZAR", amountZar: receipt.amountZar, category: receipt.category, vatZar: receipt.vatZar,
    ...(receipt.invoice ? { invoice } : {}), ...(receipt.description ? { description: receipt.description } : {}),
  };
}

export async function PATCH(req: Request, { params }: Params) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const id = (await params).id;
  let key: string | null = null;
  try {
    const found = find(ctx, id);
    if (!found) return notFound();
    if (ctx.required && !canEnterReceipts(ctx.user, found.trip)) return forbidden("Only the claim's owner, finance or an administrator can change receipts.");
    if (found.receipt.allowance) {
      throw new EntryError("This is an allowance line: remove it and add it again through POST /api/expenses/allowances.", 409, undefined, "allowance_line");
    }
    const { body, file } = await readEntryRequest(req);
    const extra = unknownField(body, ["removeFile", "actorId"]);
    if (extra) throw new EntryError(`Unknown field: ${extra}.`, 400, extra);
    if (body.removeFile !== undefined && typeof body.removeFile !== "boolean") throw new EntryError("removeFile must be true or false.", 400, "removeFile");
    if (body.removeFile && file) throw new EntryError("Send a new file or removeFile, not both.", 400, "removeFile");
    assertReceiptEditable(found.trip, found.receipt);
    const { removeFile, actorId: bodyActor, ...changes } = body;
    const merged = { ...currentFields(found.receipt), ...changes };
    // A rand amount follows a changed ZAR amount unless it is sent too.
    if (merged.currency === "ZAR" && !("amountZar" in changes)) delete merged.amountZar;
    // A rand amount taken from the reference rates is taken again for the new amount, currency or date.
    if (merged.currency !== "ZAR" && !("amountZar" in changes) && (found.receipt.fx?.source === "table" || ("currency" in changes && (found.receipt.currency ?? "ZAR") === "ZAR"))) delete merged.amountZar;
    const fields = validateFields(merged, found.trip.orgId);
    const checked = file ? await checkFile(file) : null;
    const actorId = actorIdFor(ctx, bodyActor) ?? found.trip.ownerId;
    if (checked) key = await receiptFileStore().put(checked.bytes);
    const result = await db.tx(async () => {
      const again = find(ctx, id);
      if (!again) throw new EntryError("receipt not found", 404);
      const dropped = editReceipt(again.trip, again.receipt, fields, {
        ...(checked && key ? { replace: { key, name: checked.name, contentType: checked.contentType, size: checked.size, sha256: checked.sha256 } } : {}),
        ...(removeFile ? { remove: true } : {}),
      }, actorId);
      await refreshExpenseNarrative(again.trip, actorId);
      return { receipt: again.receipt, trip: again.trip, dropped };
    });
    key = null;
    if (result.dropped) await receiptFileStore().delete(result.dropped).catch(() => undefined);
    return json({ receipt: publicReceipt(result.receipt), item: queueItem(result.receipt), tripTotalZar: result.trip.totalZar });
  } catch (error) {
    if (key) await receiptFileStore().delete(key).catch(() => undefined);
    const response = entryErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

export async function DELETE(req: Request, { params }: Params) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const id = (await params).id;
  try {
    const found = find(ctx, id);
    if (!found) return notFound();
    if (ctx.required && !canEnterReceipts(ctx.user, found.trip)) return forbidden("Only the claim's owner, finance or an administrator can remove receipts.");
    const actorId = actorIdFor(ctx, undefined) ?? found.trip.ownerId;
    const result = await db.tx(async () => {
      const again = find(ctx, id);
      if (!again) throw new EntryError("receipt not found", 404);
      const removed = removeReceipt(again.trip, again.receipt, actorId);
      await refreshExpenseNarrative(again.trip, actorId);
      return { ...removed, trip: again.trip };
    });
    if (result.key) await receiptFileStore().delete(result.key).catch(() => undefined);
    return json({ removed: id, tripTotalZar: result.trip.totalZar, rechecked: result.rechecked });
  } catch (error) {
    const response = entryErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

