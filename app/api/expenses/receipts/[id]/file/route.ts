/**
 * GET /api/expenses/receipts/{id}/file
 * The receipt's document, as an attachment. Same access as the receipt:
 * owner or delegate, finance, administrators of the same organisation;
 * everyone else (and a receipt without a document) gets 404.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { canViewReceipt, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import type { EnteredReceipt } from "@/lib/expenses/entry";
import { receiptFileStore } from "@/lib/expenses/storage";

export const runtime = "nodejs";

const notFound = () => Response.json({ error: "receipt file not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const { id } = await params;
  const receipt = db.state.receipts.find((candidate) => candidate.id === id) as EnteredReceipt | undefined;
  if (!receipt || (ctx.required && !canViewReceipt(ctx.user, receipt)) || !receipt.file) return notFound();
  const bytes = await receiptFileStore().get(receipt.file.key);
  if (!bytes) return notFound();
  const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }[receipt.file.contentType];
  const asciiName = receipt.file.name.replace(/[^\x20-\x7e]/g, "_").replace(/[\\"]/g, "_") || `receipt.${extension}`;
  return new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": receipt.file.contentType,
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(receipt.file.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
