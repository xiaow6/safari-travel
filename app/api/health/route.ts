import { ensureBooted } from "@/lib/server/bootstrap";
import { db, verifyAuditChain } from "@/lib/db/store";
import { getRuntimeMode } from "@/lib/server/config";

export const runtime = "nodejs";

export async function GET() {
  ensureBooted();
  const brokenAt = verifyAuditChain();
  return Response.json({
    ok: true,
    ...getRuntimeMode(),
    persistence: db.persistence,
    auditChainOk: brokenAt === -1,
    auditBrokenAtIndex: brokenAt,
    counts: {
      users: db.state.users.length,
      costCentres: db.state.costCentres.length,
      approvalFlows: db.state.approvalFlows.length,
      trips: db.state.trips.length,
      tasks: db.state.aiTasks.length,
      auditEntries: db.state.auditLog.length,
    },
    version: "0.4.0",
  });
}
