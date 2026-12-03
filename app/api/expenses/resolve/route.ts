import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, canResolveReceipt, canViewReceipt, forbidden, requireActor } from "@/lib/auth/access";
import { appendAudit, db, newId } from "@/lib/db/store";
import { syncExpenseTotal } from "@/lib/pipeline/demo";
import { getDemoVatBatch, getRuntimeMode } from "@/lib/server/config";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const body = (await req.json().catch(() => null)) as {
    receiptId?: string;
    decision?: "business" | "personal";
    actorId?: string;
  } | null;
  if (!body?.receiptId || !["business", "personal"].includes(body.decision ?? "")) {
    return Response.json({ error: "receiptId and a business/personal decision required" }, { status: 400 });
  }
  const receipt = db.state.receipts.find((r) => r.id === body.receiptId);
  if (!receipt || (ctx.required && !canViewReceipt(ctx.user, receipt))) {
    return Response.json({ error: "receipt not found" }, { status: 404 });
  }
  if (ctx.required && !canResolveReceipt(ctx.user, receipt)) return forbidden();
  const actorId = actorIdFor(ctx, body.actorId);

  await db.tx(() => {
    if (receipt.resolution === body.decision) return;
    receipt.resolution = body.decision;
    if (body.decision === "business") {
      receipt.status = "matched";
      if (receipt.vatZar > 0 && !db.state.vatInvoices.some((v) => v.receiptId === receipt.id)) {
        db.state.vatInvoices.push({
          id: newId("VAT"),
          tripId: receipt.tripId,
          receiptId: receipt.id,
          amountZar: receipt.amountZar,
          vatZar: receipt.vatZar,
          sarsValid: receipt.vatZar >= 10 && receipt.amountZar >= 50,
          batchId: getRuntimeMode().mode === "demo"
            ? getDemoVatBatch()
            : `Q${Math.floor(new Date().getUTCMonth() / 3) + 1}-${new Date().getUTCFullYear()}`,
        });
      }
    } else {
      // personal — drop the trip claim, no VAT recovery
      receipt.status = "matched";
      db.state.vatInvoices = db.state.vatInvoices.filter((v) => v.receiptId !== receipt.id);
    }
    const trip = db.state.trips.find((t) => t.id === receipt.tripId);
    if (trip?.pipeline === "expense") {
      syncExpenseTotal(trip);
      trip.updatedAt = new Date().toISOString();
    }
    appendAudit({
      orgId: db.state.organizations[0]?.id ?? "ORG-default",
      actorId: actorId ?? "anon",
      actorKind: "human",
      action: `expense:resolve:${body.decision}`,
      subjectKind: "receipt",
      subjectId: receipt.id,
      payload: { vendor: receipt.vendor, amountZar: receipt.amountZar },
    });
  });

  return Response.json({ receipt });
}
