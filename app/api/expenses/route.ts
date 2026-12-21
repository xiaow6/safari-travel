/**
 * GET /api/expenses[?tripId=…]
 * Receipts and VAT claims the caller may see (unchanged keys; a stored
 * document appears as file metadata plus fileUrl, never its storage key), plus the
 * exception queue: groups pending / awaitingEmployee / autoApproved /
 * handled, each item with its rule hits and suggested action.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canSeeReceipt } from "@/lib/expenses/access";
import { publicReceipt } from "@/lib/expenses/entry";
import { groupQueue } from "@/lib/expenses/queue";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const tripId = new URL(req.url).searchParams.get("tripId");
  if (tripId !== null && (!tripId || tripId.length > 100)) return Response.json({ error: "tripId must be a trip id." }, { status: 400 });
  const receipts = (ctx.required
    ? db.state.receipts.filter((receipt) => canSeeReceipt(ctx.user, receipt))
    : db.state.receipts).filter((receipt) => !tripId || receipt.tripId === tripId);
  const visible = new Set(receipts.map((receipt) => receipt.id));
  return Response.json({
    receipts: receipts.map(publicReceipt),
    vatInvoices: db.state.vatInvoices.filter((invoice) => visible.has(invoice.receiptId)),
    queue: groupQueue(receipts),
  });
}
