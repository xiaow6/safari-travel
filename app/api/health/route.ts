import { ensureBooted } from "@/lib/server/bootstrap";
import { db, verifyAuditChain } from "@/lib/db/store";
import { getAuthMode, getRuntimeMode } from "@/lib/server/config";
import { sessionToken, userForToken } from "@/lib/auth/session";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  // Liveness stays public for deploy probes; data volumes need a session.
  if (getAuthMode() === "required" && !userForToken(sessionToken(req))) {
    return Response.json({ ok: true, ...getRuntimeMode(), authMode: "required", version: "0.4.0" });
  }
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
