import { ensureBooted } from "@/lib/server/bootstrap";
import { db, verifyAuditChain } from "@/lib/db/store";
import { getAuthMode, getRuntimeMode } from "@/lib/server/config";
import { sessionToken, userForToken } from "@/lib/auth/session";

export const runtime = "nodejs";

/** Outbox backlog; only in the single-organisation demonstration response. */
function outboxHealth() {
  const rows = db.state.notificationOutbox ?? [];
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  const waiting = rows.filter((row) => row.status === "pending" || row.status === "sending");
  const oldest = waiting.reduce<string | null>((min, row) => (!min || row.createdAt < min ? row.createdAt : min), null);
  return {
    backlog: waiting.length,
    failed: count("failed"),
    suppressed: count("suppressed"),
    sent: count("sent"),
    oldestBacklogAt: oldest,
  };
}

export async function GET(req: Request) {
  ensureBooted();
  // Liveness stays public for deploy probes. With sign-in required the store
  // holds several organisations, so store-wide volumes are shown to nobody
  // here: an administrator gets only the integrity flags, and reads their own
  // organisation's outbox on the notifications page.
  if (getAuthMode() === "required") {
    const user = userForToken(sessionToken(req));
    const base = { ok: true, ...getRuntimeMode(), authMode: "required", version: "0.4.0" };
    if (user?.role !== "admin") return Response.json(base);
    return Response.json({ ...base, persistence: db.persistence, auditChainOk: verifyAuditChain() === -1 });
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
    notifications: outboxHealth(),
    version: "0.4.0",
  });
}
