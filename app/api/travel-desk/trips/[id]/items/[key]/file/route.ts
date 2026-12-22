/**
 * GET /api/travel-desk/trips/{id}/items/{legKey}/file
 * The e-ticket or voucher, as an attachment: the travel desk, administrators,
 * the owner or their delegate, the approvers and the travellers of the trip.
 * Everyone else, and an item without a document, gets 404.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { receiptFileStore } from "@/lib/expenses/storage";
import { itemFile } from "@/lib/org/fulfilment";
import { requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

const notFound = () => Response.json({ error: "document not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  ensureBooted();
  const user = requireSignedIn(req, "The travel desk");
  if (user instanceof Response) return user;
  const { id, key } = await params;
  const trip = db.state.trips.find((candidate) => candidate.id === id);
  const file = trip && trip.orgId === user.orgId ? itemFile(user, trip, key) : null;
  if (!file) return notFound();
  const bytes = await receiptFileStore().get(file.key);
  if (!bytes) return notFound();
  const asciiName = file.name.replace(/[^\x20-\x7e]/g, "_").replace(/[\\"]/g, "_") || "document";
  return new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
