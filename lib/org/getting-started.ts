/**
 * Getting-started progress from data (round 9, O6 / U20). For the signed-in
 * person's role, each step of the first sign-in checklist
 * (components/safiri/first-run.tsx, same step ids) says whether the data
 * shows it done: true, false, or null when data cannot tell (for example
 * "look at the reports"); for null the client keeps what the person opened
 * (User.preferences.firstRun). Nothing here is stored.
 */
import type { User } from "../db/schema";
import { db } from "../db/store";

export interface StepStatus { id: string; done: boolean | null; evidence: string | null }

const APPROVERS = new Set(["manager", "director", "executive"]);
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-ZA")} ${n === 1 ? one : many}`;

export function gettingStarted(user: User): { role: User["role"]; steps: StepStatus[]; done: number; derivable: number } {
  const state = db.state;
  const orgTrips = state.trips.filter((trip) => trip.orgId === user.orgId);
  const mine = orgTrips.filter((trip) => trip.ownerId === user.id);
  const bookings = mine.filter((trip) => (trip.pipeline ?? "booking") === "booking");
  const claims = mine.filter((trip) => trip.pipeline === "expense");
  const audit = (pred: (action: string) => boolean) => state.auditLog.filter((entry) => entry.orgId === user.orgId && entry.actorId === user.id && pred(entry.action));
  let steps: StepStatus[];

  if (user.role === "admin") {
    const org = state.organizations.find((candidate) => candidate.id === user.orgId);
    const people = state.users.filter((person) => person.orgId === user.orgId && !person.deactivatedAt).length;
    const sent = (state.notificationOutbox ?? []).filter((row) => row.orgId === user.orgId && row.status === "sent").length;
    const limits = Boolean(org?.hotelCaps || org?.restrictedDestinations);
    steps = [
      { id: "people", done: people > 1, evidence: count(people, "active person", "active people") },
      { id: "policy", done: Boolean(org?.approvalPolicy), evidence: org?.approvalPolicy ? "Approval policy saved." : null },
      { id: "limits", done: limits, evidence: limits ? [org?.hotelCaps && "Hotel caps saved.", org?.restrictedDestinations && "Restricted destinations saved."].filter(Boolean).join(" ") : null },
      { id: "notify", done: sent > 0 ? true : null, evidence: sent > 0 ? count(sent, "e-mail sent", "e-mails sent") : null },
    ];
  } else if (user.role === "finance") {
    const decided = state.receipts.filter((receipt) => receipt.review?.decision?.by === user.id).length;
    const reconciled = orgTrips.filter((trip) => trip.pipeline === "expense" && trip.stage === "done").length;
    steps = [
      { id: "review", done: decided > 0 ? true : null, evidence: decided > 0 ? count(decided, "receipt decided", "receipts decided") : null },
      { id: "reconcile", done: reconciled > 0, evidence: reconciled > 0 ? count(reconciled, "claim posted to the ledger", "claims posted to the ledger") : null },
      { id: "reports", done: null, evidence: null },
    ];
  } else if (APPROVERS.has(user.role)) {
    const decisions = orgTrips.filter((trip) => (trip.approvals ?? []).some((decision) => decision.approverId === user.id)).length;
    steps = [
      { id: "queue", done: decisions > 0 ? true : null, evidence: null },
      { id: "decide", done: decisions > 0, evidence: decisions > 0 ? count(decisions, "request decided", "requests decided") : null },
      { id: "plan", done: bookings.length > 0, evidence: bookings.length > 0 ? count(bookings.length, "trip planned", "trips planned") : null },
    ];
  } else {
    const booked = bookings.filter((trip) => ["booked", "completed"].includes(String(trip.status)) || ["distribute", "done"].includes(String(trip.stage))).length;
    const asked = state.receipts.filter((receipt) => claims.some((claim) => claim.id === receipt.tripId) && receipt.review?.infoRequest).length;
    const answered = audit((action) => action === "expense:review:employee-response").length;
    steps = [
      { id: "plan", done: bookings.length > 0, evidence: bookings.length > 0 ? count(bookings.length, "trip planned", "trips planned") : null },
      { id: "follow", done: booked > 0 ? true : null, evidence: booked > 0 ? count(booked, "trip booked", "trips booked") : null },
      { id: "reconcile", done: claims.length > 0, evidence: claims.length > 0 ? count(claims.length, "expense claim", "expense claims") : null },
      { id: "answer", done: answered > 0 ? true : asked > 0 ? false : null, evidence: answered > 0 ? count(answered, "answer sent", "answers sent") : null },
    ];
  }
  return {
    role: user.role,
    steps,
    done: steps.filter((step) => step.done === true).length,
    derivable: steps.filter((step) => step.done !== null).length,
  };
}
