/**
 * POST /api/expenses/resolve  { receiptId, decision: "business" | "personal" }
 * Older business/personal decision, kept for the current resolve screen:
 * business = approve, personal = reject, through the same exception queue
 * (it may also change an item already decided, as before). With real
 * sign-in only finance or an administrator may decide, never on their own claim.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, canViewReceipt, forbidden, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canDecideClaim } from "@/lib/expenses/access";
import { decideReceipt } from "@/lib/expenses/queue";
import type { ExpenseReceipt } from "@/lib/expenses/types";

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
  const receipt = db.state.receipts.find((r) => r.id === body.receiptId) as ExpenseReceipt | undefined;
  if (!receipt || (ctx.required && !canViewReceipt(ctx.user, receipt))) {
    return Response.json({ error: "receipt not found" }, { status: 404 });
  }
  const trip = db.state.trips.find((t) => t.id === receipt.tripId);
  if (!trip) return Response.json({ error: "receipt not found" }, { status: 404 });
  if (ctx.required && !canDecideClaim(ctx.user, trip)) return forbidden("Only finance can decide expense exceptions, and not on their own claim.");
  const actorId = actorIdFor(ctx, body.actorId) ?? "anon";

  await db.tx(() => {
    if (receipt.resolution === body.decision) return;
    decideReceipt(receipt, body.decision === "business" ? "approve" : "reject", actorId, { override: true });
  });

  return Response.json({ receipt });
}
