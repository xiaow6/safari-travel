/**
 * POST /api/expenses/receipts/read  (round 11 Y4)
 *   multipart/form-data: "data" = { tripId }, "file" = PDF / JPEG / PNG (≤ 5 MB), required
 * Asks the receipt reader (lib/providers getReceiptReader; the local
 * stand-in reads nothing) to suggest entry fields for the document, for the
 * entry form to prefill. Saves nothing: no receipt, no stored file. The
 * person checks or changes the values and submits POST /api/expenses/receipts
 * with the same file and `readFromFile: true`; the saved receipt then
 * records which fields were read, corrected or typed (receipt.entry).
 * Response: { prefill, read, rejected, reader, note, saved: false }.
 * Who: as POST /api/expenses/receipts.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { canViewTrip, forbidden, orgTrip, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canEnterReceipts } from "@/lib/expenses/access";
import { assertClaimOpenForAdd, checkFile, EntryError } from "@/lib/expenses/entry";
import { entryErrorResponse, json, readEntryRequest } from "@/lib/expenses/http";
import { readReceiptForPrefill } from "@/lib/providers/receipt-reading";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  try {
    const { body, file } = await readEntryRequest(req);
    const extra = Object.keys(body).find((key) => key !== "tripId" && key !== "actorId");
    if (extra) throw new EntryError(`Unknown field: ${extra}.`, 400, extra);
    if (typeof body.tripId !== "string" || !body.tripId || body.tripId.length > 100) throw new EntryError("tripId required.", 400, "tripId");
    const trip = ctx.required ? orgTrip(ctx.user, body.tripId) : db.state.trips.find((candidate) => candidate.id === body.tripId);
    if (!trip || (ctx.required && !canViewTrip(ctx.user, trip))) return json({ error: "claim not found" }, 404);
    if (ctx.required && !canEnterReceipts(ctx.user, trip)) return forbidden("Only the claim's owner, finance or an administrator can add receipts.");
    assertClaimOpenForAdd(trip);
    if (!file) throw new EntryError('Attach the document as "file" to read it.', 400, "file");
    const checked = await checkFile(file);
    const result = await readReceiptForPrefill({ bytes: checked.bytes, contentType: checked.contentType, sha256: checked.sha256, name: checked.name, orgId: trip.orgId });
    return json(result, 200);
  } catch (error) {
    const response = entryErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
