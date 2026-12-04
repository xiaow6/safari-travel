/**
 * POST /api/expenses/review
 *   { receiptId, action: "approve" | "reject", note? }
 *   { receiptId, action: "request-info", message }
 * Finance (or an administrator) decides a queued receipt, never on their own
 * claim. request-info moves it to "awaiting employee".
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, canViewReceipt, forbidden, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canDecideClaim } from "@/lib/expenses/access";
import { decideReceipt, QueueError, queueItem, requestInfo } from "@/lib/expenses/queue";
import type { ExpenseReceipt } from "@/lib/expenses/types";

export const runtime = "nodejs";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
// eslint-disable-next-line no-control-regex
const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Request body must be a JSON object." }, 400);
  const allowed = ["receiptId", "action", "note", "message", "actorId"];
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra) return json({ error: `Unknown field: ${extra}.`, field: extra }, 400);
  if (typeof body.receiptId !== "string" || !body.receiptId) return json({ error: "receiptId required.", field: "receiptId" }, 400);
  if (!["approve", "reject", "request-info"].includes(String(body.action))) return json({ error: "action must be approve, reject or request-info.", field: "action" }, 400);
  if (body.action === "request-info" && !text(body.message, 1000)) return json({ error: "message (1–1000 characters) says what the employee must supply.", field: "message" }, 400);
  if (body.action !== "request-info" && body.message !== undefined) return json({ error: "message is only for request-info; use note.", field: "message" }, 400);
  if (body.note !== undefined && !text(body.note, 1000)) return json({ error: "note must be 1–1000 characters.", field: "note" }, 400);

  const receipt = db.state.receipts.find((candidate) => candidate.id === body.receiptId) as ExpenseReceipt | undefined;
  if (!receipt || (ctx.required && !canViewReceipt(ctx.user, receipt))) return json({ error: "receipt not found" }, 404);
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  if (!trip) return json({ error: "receipt not found" }, 404);
  if (ctx.required && !canDecideClaim(ctx.user, trip)) return forbidden("Only finance can decide expense exceptions, and not on their own claim.");
  const actorId = actorIdFor(ctx, body.actorId) ?? "USR-finance";

  try {
    await db.tx(() => {
      if (body.action === "request-info") requestInfo(receipt, String(body.message).trim(), actorId);
      else decideReceipt(receipt, body.action as "approve" | "reject", actorId, { note: typeof body.note === "string" ? body.note.trim() : undefined });
    });
  } catch (error) {
    if (error instanceof QueueError) return json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
  return json({ item: queueItem(receipt), tripTotalZar: trip.totalZar });
}
