/**
 * GET /api/people[?q=][&limit=]
 * → { people: [{ id, name, department, email }] }
 * Colleagues of the signed-in person's organisation, for choosing who travels
 * (UI round 12, V4: the review page's people picker). Active people only;
 * name, department and work e-mail, nothing from the traveller profile.
 * At most 20 (limit 1–50); q matches name, e-mail or department.
 * Demonstration: the demo actor's organisation.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const actor = requireActor(req);
  if (actor instanceof Response) return actor;
  const orgId = actor.required ? actor.user.orgId : (db.state.users.find((u) => u.id === "USR-sipho") ?? db.state.users[0])?.orgId;
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  if (q.length > 100) return Response.json({ error: "The search is too long.", field: "q" }, { status: 400 });
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  const people = db.state.users
    .filter((u) => u.orgId === orgId && !u.deactivatedAt)
    .map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim(), department: u.department ?? null, email: u.email }))
    .filter((p) => !q || [p.name, p.email, p.department ?? ""].some((text) => text.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, limit);
  return Response.json({ people }, { headers: { "Cache-Control": "no-store" } });
}
