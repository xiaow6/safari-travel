/**
 * PATCH /api/travel-desk/trips/{id}/items/{legKey}
 *   JSON { supplier?, supplierReference?, paidAmount?, paidCurrency?,
 *          paidAmountZar?, paidOn? (YYYY-MM-DD, default today), note?,
 *          updatedAt? (the item's, as last seen; null when it had no record) }
 *   or multipart/form-data: "data" = that JSON, "file" = the e-ticket or
 *   voucher (PDF / JPEG / PNG, ≤ 5 MB; replaces an earlier one).
 * Records what the desk actually issued for one booked leg. A foreign price
 * takes its rand amount from the reference rate table unless paidAmountZar is
 * sent (400 rate_missing when there is no rate). An increase above the
 * tolerance starts a price review with the approver (e-mailed).
 * → { item: FulfilmentItemView, fulfilment: TripFulfilmentView }
 * 409: not_booked, change_pending, item_issued, item_changed {current}, no_approver.
 * Travel desk and administrators of the trip's organisation.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { forbidden } from "@/lib/auth/access";
import { checkFile, EntryError } from "@/lib/expenses/entry";
import { entryErrorResponse, readEntryRequest } from "@/lib/expenses/http";
import { receiptFileStore } from "@/lib/expenses/storage";
import { isTravelDesk, RECORD_KEYS, recordItem, tripFulfilmentView } from "@/lib/org/fulfilment";
import { errorResponse, json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; key: string }> };

export async function PATCH(req: Request, { params }: Params) {
  ensureBooted();
  const user = requireSignedIn(req, "The travel desk");
  if (user instanceof Response) return user;
  if (!isTravelDesk(user)) return forbidden("Travel desk access required.");
  const { id, key } = await params;
  const trip = db.state.trips.find((candidate) => candidate.id === id && candidate.orgId === user.orgId);
  if (!trip) return json({ error: "trip not found" }, 404);
  let body: Record<string, unknown>;
  let file: File | null;
  try {
    ({ body, file } = await readEntryRequest(req));
  } catch (error) {
    return entryErrorResponse(error) ?? json({ error: "Request body must be a JSON object." }, 400);
  }
  const extra = Object.keys(body).find((name) => !(RECORD_KEYS as readonly string[]).includes(name));
  if (extra) return json({ error: `Unknown field "${extra}".`, field: extra }, 400);
  let stored: string | null = null;
  try {
    const checked = file ? await checkFile(file) : null;
    if (checked) stored = await receiptFileStore().put(checked.bytes);
    const at = new Date().toISOString();
    const { replacedKey } = await db.tx(() => recordItem(user, trip, key, body, checked && stored
      ? { key: stored, name: checked.name, contentType: checked.contentType, size: checked.size, sha256: checked.sha256, uploadedAt: at, uploadedBy: user.id }
      : null));
    stored = null;
    if (replacedKey) await receiptFileStore().delete(replacedKey).catch(() => undefined);
  } catch (error) {
    if (stored) await receiptFileStore().delete(stored).catch(() => undefined);
    if (error instanceof EntryError) return entryErrorResponse(error)!;
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
  const fulfilment = tripFulfilmentView(user, trip);
  return json({ item: fulfilment.items.find((item) => item.legKey === key), fulfilment });
}
