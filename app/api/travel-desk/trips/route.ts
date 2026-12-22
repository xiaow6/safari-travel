/**
 * GET /api/travel-desk/trips[?state=to-issue|waiting-on-approver|issued|all][&when=upcoming|departed|all][&q=]
 * Each trip has departureDate and departed (first travel day before today).
 * The travel desk's queue: booked (simulated) trips of the organisation whose
 * real tickets and vouchers the desk issues, soonest departure first. Without
 * state: every trip not yet fully issued.
 * → { trips: [TripFulfilmentView], counts { toIssue, waitingOnApprover,
 *     changePending, issued (trips not yet departed), departed, departedNotIssued }, tolerance { percent, zar, updatedAt, updatedBy, isDefault } }
 * Travel desk (User.travelDesk) and administrators; required sign-in only.
 * See lib/org/fulfilment.ts.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { forbidden } from "@/lib/auth/access";
import { deskQueue, isTravelDesk, type QueueFilter } from "@/lib/org/fulfilment";
import { json, requireSignedIn } from "@/lib/org/http";

export const runtime = "nodejs";

const STATES = new Set(["to-issue", "waiting-on-approver", "issued", "all"]);

export async function GET(req: Request) {
  ensureBooted();
  const user = requireSignedIn(req, "The travel desk");
  if (user instanceof Response) return user;
  if (!isTravelDesk(user)) return forbidden("Travel desk access required.");
  const url = new URL(req.url);
  const state = url.searchParams.get("state");
  if (state !== null && !STATES.has(state)) return json({ error: "state must be to-issue, waiting-on-approver, issued or all.", field: "state" }, 400);
  const when = url.searchParams.get("when");
  if (when !== null && !["upcoming", "departed", "all"].includes(when)) return json({ error: "when must be upcoming, departed or all.", field: "when" }, 400);
  const q = url.searchParams.get("q") ?? undefined;
  if (q && q.length > 100) return json({ error: "The search is too long.", field: "q" }, 400);
  return json(deskQueue(user, { ...(state ? { state: state as QueueFilter["state"] } : {}), ...(q ? { q } : {}), ...(when ? { when: when as QueueFilter["when"] } : {}) }));
}
