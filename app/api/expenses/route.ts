import { ensureBooted } from "@/lib/server/bootstrap";
import { canViewReceipt, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  if (ctx.required) {
    const receipts = db.state.receipts.filter((receipt) => canViewReceipt(ctx.user, receipt));
    const visible = new Set(receipts.map((receipt) => receipt.id));
    return Response.json({
      receipts,
      vatInvoices: db.state.vatInvoices.filter((invoice) => visible.has(invoice.receiptId)),
    });
  }
  return Response.json({
    receipts: db.state.receipts,
    vatInvoices: db.state.vatInvoices,
  });
}
