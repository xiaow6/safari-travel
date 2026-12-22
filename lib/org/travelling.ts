/**
 * Who is travelling (round 10, G3): the people of the organisation away on a
 * day or in a period, for duty of care and planning. One row per traveller
 * per trip: name, department, where and when, and how far the booking got.
 * Never money, never profile values (documents, dates of birth, contacts).
 *
 * Scope:
 *   administrators, the travel desk, finance and travel managers: the whole organisation;
 *   managers, directors and executives: the people who report to them (directly
 *   or further down), and the trips they approved;
 *   everyone else: refused.
 *
 * Trips: bookings (not expense claims) that are submitted or further and not
 * cancelled. A trip still waiting for approval is listed as such.
 */
import type { Trip, User } from "../db/schema";
import { db } from "../db/store";
import { businessToday } from "../pipeline/clock";
import { cityName } from "./identity";
import { isTravelDesk } from "./fulfilment";
import { FulfilmentError } from "./fulfilment";

export const MAX_RANGE_DAYS = 92;
const ORG_WIDE = new Set(["admin", "finance", "travel_manager"]);
const MANAGERS = new Set(["manager", "director", "executive"]);
const LISTED = new Set(["awaiting-approval", "approved", "booked", "in-flight", "completed"]);

export type TravellingScope = "organisation" | "reports";

export function travellingScope(user: User): TravellingScope | null {
  if (ORG_WIDE.has(user.role) || isTravelDesk(user)) return "organisation";
  if (MANAGERS.has(user.role)) return "reports";
  return null;
}

/** Everyone whose manager chain reaches the viewer (cycles and long chains are cut off). */
function reportsOf(viewer: User): Set<string> {
  const people = db.state.users.filter((user) => user.orgId === viewer.orgId);
  const byId = new Map(people.map((user) => [user.id, user]));
  const out = new Set<string>();
  for (const person of people) {
    let current = person.managerId ? byId.get(person.managerId) : undefined;
    for (let depth = 0; current && depth < 12; depth += 1) {
      if (current.id === viewer.id) { out.add(person.id); break; }
      current = current.managerId ? byId.get(current.managerId) : undefined;
    }
  }
  return out;
}

const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export interface TravellingQuery { from: string; to: string; q: string | null; status: "all" | "booked" }

export function parseTravellingQuery(params: URLSearchParams): TravellingQuery {
  const allowed = new Set(["date", "from", "to", "q", "status"]);
  const extra = [...params.keys()].find((key) => !allowed.has(key));
  if (extra) throw new FulfilmentError(`Unknown filter "${extra}".`, 400, undefined, extra);
  const date = params.get("date");
  if (date !== null && (params.has("from") || params.has("to"))) throw new FulfilmentError("Send a date, or a from and to, not both.", 400, undefined, "date");
  const from = date ?? params.get("from") ?? businessToday();
  const to = date ?? params.get("to") ?? from;
  for (const [field, value] of [["from", from], ["to", to]] as const) {
    if (!validDay(value)) throw new FulfilmentError("Dates must be calendar days such as 2026-09-15.", 400, undefined, date !== null ? "date" : field);
  }
  if (to < from) throw new FulfilmentError("The end of the period is before its start.", 400, undefined, "to");
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 > MAX_RANGE_DAYS) throw new FulfilmentError(`A period can be at most ${MAX_RANGE_DAYS} days.`, 400, undefined, "to");
  const q = params.get("q")?.trim() || null;
  if (q && q.length > 100) throw new FulfilmentError("The search is too long.", 400, undefined, "q");
  const status = params.get("status") ?? "all";
  if (status !== "all" && status !== "booked") throw new FulfilmentError('status must be "all" or "booked".', 400, undefined, "status");
  return { from, to, q, status };
}

/** Where the booking stands, in one word the UI can label. */
function bookingStatus(trip: Trip): "awaiting-approval" | "approved" | "booked" | "issued" | "completed" {
  if (trip.status === "completed") return "completed";
  if (trip.status === "booked" || trip.status === "in-flight") return trip.fulfilment?.completedAt ? "issued" : "booked";
  if (trip.status === "approved") return "approved";
  return "awaiting-approval";
}

export function whoIsTravelling(viewer: User, query: TravellingQuery) {
  const scope = travellingScope(viewer);
  if (!scope) throw new FulfilmentError("Only administrators, finance, the travel desk and managers can see who is travelling.", 403);
  const reports = scope === "reports" ? reportsOf(viewer) : null;
  const users = new Map(db.state.users.filter((user) => user.orgId === viewer.orgId).map((user) => [user.id, user]));
  const rows: Array<{
    userId: string; name: string; department: string | null; tripId: string; origin: string | null; originName: string | null;
    destination: string; destinationName: string | null; startDate: string; endDate: string;
    bookingStatus: ReturnType<typeof bookingStatus>; isOwner: boolean; ownerName: string | null;
  }> = [];
  const q = query.q?.toLowerCase() ?? null;
  for (const trip of db.state.trips) {
    if (trip.orgId !== viewer.orgId || (trip.pipeline ?? "booking") !== "booking" || !LISTED.has(trip.status)) continue;
    const start = trip.startDate.slice(0, 10);
    const end = (trip.endDate || trip.startDate).slice(0, 10);
    if (end < query.from || start > query.to) continue;
    const status = bookingStatus(trip);
    if (query.status === "booked" && !["booked", "issued", "completed"].includes(status)) continue;
    const approved = trip.approvals.some((decision) => decision.approverId === viewer.id);
    for (const travellerId of [...new Set(trip.travellerIds.length ? trip.travellerIds : [trip.ownerId])]) {
      if (reports && !approved && !reports.has(travellerId)) continue;
      const person = users.get(travellerId);
      const name = person ? `${person.firstName} ${person.lastName}` : "A colleague";
      const destinationName = cityName(trip.destination) ?? null;
      if (q && ![name, trip.destination, destinationName ?? "", person?.department ?? "", trip.id].some((value) => value.toLowerCase().includes(q))) continue;
      const owner = users.get(trip.ownerId);
      rows.push({
        userId: travellerId, name, department: person?.department ?? null, tripId: trip.id,
        origin: trip.origin ?? null, originName: cityName(trip.origin) ?? null,
        destination: trip.destination, destinationName, startDate: start, endDate: end,
        bookingStatus: status, isOwner: travellerId === trip.ownerId, ownerName: owner ? `${owner.firstName} ${owner.lastName}` : null,
      });
    }
  }
  rows.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name) || a.tripId.localeCompare(b.tripId));
  return {
    from: query.from,
    to: query.to,
    scope,
    travellers: rows,
    people: new Set(rows.map((row) => row.userId)).size,
    trips: new Set(rows.map((row) => row.tripId)).size,
  };
}
