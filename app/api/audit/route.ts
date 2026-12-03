import { ensureBooted } from "@/lib/server/bootstrap";
import { db, verifyAuditChain } from "@/lib/db/store";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const url = new URL(req.url);
  const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit") ?? "100")));
  const tail = db.state.auditLog.slice(-limit);
  const brokenAt = verifyAuditChain();
  return Response.json({
    entries: tail,
    chainOk: brokenAt === -1,
    brokenAt,
    total: db.state.auditLog.length,
  });
}
