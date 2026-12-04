/**
 * POST /api/expenses/respond
 *   { receiptId, message, receiptAttached?, description?,
 *     invoice?: { kind?, supplierVatNumber?, invoiceNumber?, recipientName?, recipientVatNumber? } }
 * The claim's owner (or their delegate) answers finance's request; the item
 * goes back to pending with the rules evaluated again.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { actorIdFor, canViewReceipt, forbidden, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { canRespondToClaim } from "@/lib/expenses/access";
import { QueueError, queueItem, respondToRequest, type EmployeeResponse } from "@/lib/expenses/queue";
import type { ExpenseReceipt } from "@/lib/expenses/types";

export const runtime = "nodejs";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
// eslint-disable-next-line no-control-regex
const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
const INVOICE_KEYS = ["kind", "supplierVatNumber", "invoiceNumber", "recipientName", "recipientVatNumber"];

export async function POST(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Request body must be a JSON object." }, 400);
  const extra = Object.keys(body).find((key) => !["receiptId", "message", "receiptAttached", "description", "invoice", "actorId"].includes(key));
  if (extra) return json({ error: `Unknown field: ${extra}.`, field: extra }, 400);
  if (typeof body.receiptId !== "string" || !body.receiptId) return json({ error: "receiptId required.", field: "receiptId" }, 400);
  if (!text(body.message, 2000)) return json({ error: "message (1–2000 characters) required.", field: "message" }, 400);
  if (body.receiptAttached !== undefined && typeof body.receiptAttached !== "boolean") return json({ error: "receiptAttached must be true or false.", field: "receiptAttached" }, 400);
  if (body.description !== undefined && !text(body.description, 500)) return json({ error: "description must be 1–500 characters.", field: "description" }, 400);
  let invoice: EmployeeResponse["invoice"];
  if (body.invoice !== undefined) {
    const value = body.invoice as Record<string, unknown>;
    if (!value || typeof value !== "object" || Array.isArray(value)) return json({ error: "invoice must be an object.", field: "invoice" }, 400);
    const bad = Object.keys(value).find((key) => !INVOICE_KEYS.includes(key));
    if (bad) return json({ error: `Unknown field: invoice.${bad}.`, field: "invoice" }, 400);
    if (value.kind !== undefined && !["full", "abridged", "none"].includes(String(value.kind))) return json({ error: "invoice.kind must be full, abridged or none.", field: "invoice" }, 400);
    for (const key of INVOICE_KEYS.slice(1)) {
      if (value[key] !== undefined && !text(value[key], 100)) return json({ error: `invoice.${key} must be 1–100 characters.`, field: "invoice" }, 400);
    }
    invoice = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === "string" ? item.trim() : item])) as EmployeeResponse["invoice"];
  }

  const receipt = db.state.receipts.find((candidate) => candidate.id === body.receiptId) as ExpenseReceipt | undefined;
  if (!receipt || (ctx.required && !canViewReceipt(ctx.user, receipt))) return json({ error: "receipt not found" }, 404);
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  if (!trip) return json({ error: "receipt not found" }, 404);
  if (ctx.required && !canRespondToClaim(ctx.user, trip)) return forbidden("Only the claim's owner can answer this request.");
  const actorId = actorIdFor(ctx, body.actorId) ?? trip.ownerId;

  try {
    await db.tx(() => respondToRequest(receipt, {
      message: String(body.message).trim(),
      ...(body.receiptAttached !== undefined ? { receiptAttached: body.receiptAttached as boolean } : {}),
      ...(body.description !== undefined ? { description: String(body.description).trim() } : {}),
      ...(invoice ? { invoice } : {}),
    }, actorId));
  } catch (error) {
    if (error instanceof QueueError) return json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
  return json({ item: queueItem(receipt) });
}
