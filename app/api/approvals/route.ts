import { ensureBooted } from "@/lib/server/bootstrap";
import { db, appendAudit } from "@/lib/db/store";
import { advanceTrip } from "@/lib/pipeline/runner";

export const runtime = "nodejs";

export async function GET() {
  ensureBooted();
  const pending = db.state.trips.filter((t) => t.status === "awaiting-approval");
  return Response.json({ pending });
}

export async function POST(req: Request) {
  ensureBooted();
  const body = (await req.json().catch(() => null)) as {
    tripId?: string;
    approverId?: string;
    decision?: "approve" | "decline" | "approve-with-note";
    note?: string;
  } | null;
  if (!body?.tripId || !body.approverId || !body.decision) {
    return new Response("tripId, approverId, decision required", { status: 400 });
  }
  if (!["approve", "approve-with-note", "decline"].includes(body.decision)) return Response.json({ error: "invalid decision" }, { status: 400 });
  const trip = db.state.trips.find((t) => t.id === body.tripId);
  if (!trip) return new Response("trip not found", { status: 404 });
  if (trip.pipeline || trip.stage) {
    // This legacy endpoint represents the manager/department gate only.
    // Mapping its generic approve to the current CFO gate would let a replay
    // of the first request accidentally complete both approvals.
    if (trip.stage !== "approve") return Response.json({ error: "Approval not allowed here; use the current stage's explicit operation." }, { status: 409 });
    try {
      const updated = await db.tx(() => advanceTrip(trip.id, body.decision === "decline" ? "decline" : "approve", { actorId: body.approverId, note: body.note, expectedStage: "approve" }));
      return Response.json({ trip: updated });
    } catch (error) {
      const message = (error as Error).message;
      return Response.json({ error: message }, { status: /actor not allowed/.test(message) ? 403 : 409 });
    }
  }
  await db.tx(() => {
    trip.approvals.push({
      stepId: "manual",
      approverId: body.approverId!,
      decision: body.decision!,
      note: body.note,
      decidedAt: new Date().toISOString(),
    });
    trip.status = body.decision === "decline" ? "cancelled" : "approved";
    trip.updatedAt = new Date().toISOString();
    appendAudit({
      orgId: trip.orgId,
      actorId: body.approverId!,
      actorKind: "human",
      action: `approval:${body.decision}`,
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { note: body.note },
    });
  });
  return Response.json({ trip });
}
