/**
 * Which audit entries become e-mails, and for whom. Pure: the input is the
 * audit entries one transaction added and the state after it; nothing is
 * read from the environment or written anywhere.
 *
 *   approval-request   the trip now waits for a person's approval → that approver
 *   approval-result    a final approval decision (or any decline) → the owner
 *   booking-confirmed  payment settled, trip booked (simulated) → owner and travellers
 *   action-needed      a step failed / price changed / payment failed → the owner
 *
 * Within one transaction each (trip, kind, recipient) yields at most one
 * notification, tied to the latest audit entry that caused it. Across
 * transactions the id `<audit id>:<recipient>` keeps one event from reaching
 * a person twice.
 */

import type { AuditLogEntry, NotificationKind, Trip, User } from "../db/schema";

export interface PlannedNotification {
  kind: NotificationKind;
  auditId: string;
  tripId: string;
  orgId: string;
  recipientId: string;
  /** booking-confirmed: owner sees amounts, travellers do not. */
  audience: "approver" | "owner" | "traveller";
  /** Facts the template needs that are not on the trip. */
  detail: NotificationDetail;
}

export type NotificationDetail =
  | { kind: "approval-request"; stage: "approve" | "finance-approve"; roleLabel: string; reassigned: boolean; reapproval: boolean }
  | { kind: "approval-result"; outcome: "approved" | "declined"; approverId: string; note?: string }
  | { kind: "booking-confirmed"; chargedZar?: number }
  | { kind: "action-needed"; reason: "step-failed"; stage: string }
  | { kind: "action-needed"; reason: "price-change"; deltaZar?: number; cartTotalZar?: number; approvedCapZar?: number }
  | { kind: "action-needed"; reason: "payment-failed" };

export const notificationId = (auditId: string, recipientId: string) => `${auditId}:${recipientId}`;

const APPROVAL_STAGES = new Set(["approve", "finance-approve"]);

/** Actions after which the trip may be waiting for a (new) approver. */
const REQUEST_TRIGGERS = new Set([
  "trip:change:requested",
  "pipeline:start:booking",
  "stage:plan:confirm",
  "stage:approve:approve",
  "approval:self-service:escalated",
  "pipeline:reroute:reapproval",
  "stage:pay:reroute-reapproval",
  "admin:approval:reassign",
]);

const PRICE_CHANGE = new Set(["pipeline:reroute:reapproval", "stage:pay:reroute-reapproval"]);

const DECISION = /^approval:(approve|approve-with-note|decline):(manager|dept-head|cfo)$/;

export interface RuleState {
  trips: Trip[];
  users: User[];
}

export function planNotifications(entries: AuditLogEntry[], state: RuleState): PlannedNotification[] {
  const byTrip = new Map<string, AuditLogEntry[]>();
  for (const entry of entries) {
    if (entry.subjectKind !== "trip" || !entry.subjectId) continue;
    const list = byTrip.get(entry.subjectId) ?? [];
    list.push(entry);
    byTrip.set(entry.subjectId, list);
  }
  const usersById = new Map(state.users.map((user) => [user.id, user]));
  const reachable = (id: string | undefined, trip: Trip): User | undefined => {
    const user = id ? usersById.get(id) : undefined;
    if (!user || user.orgId !== trip.orgId || user.deactivatedAt || !user.email) return undefined;
    return user;
  };

  const out: PlannedNotification[] = [];
  for (const [tripId, tripEntries] of byTrip) {
    const trip = state.trips.find((candidate) => candidate.id === tripId);
    if (!trip || (trip.pipeline && trip.pipeline !== "booking")) continue;
    const last = (predicate: (entry: AuditLogEntry) => boolean) => [...tripEntries].reverse().find(predicate);
    const push = (entry: AuditLogEntry, user: User | undefined, audience: PlannedNotification["audience"], detail: NotificationDetail) => {
      if (!user) return;
      if (out.some((item) => item.tripId === tripId && item.kind === detail.kind && item.recipientId === user.id)) return;
      out.push({ kind: detail.kind, auditId: entry.id, tripId, orgId: trip.orgId, recipientId: user.id, audience, detail });
    };

    // 1. Waiting for someone's approval.
    const trigger = last((entry) => REQUEST_TRIGGERS.has(entry.action));
    if (trigger && trip.stage && APPROVAL_STAGES.has(trip.stage) && trip.status !== "cancelled") {
      const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === trip.stage);
      if (step) {
        push(trigger, reachable(step.actorId, trip), "approver", {
          kind: "approval-request",
          stage: trip.stage as "approve" | "finance-approve",
          roleLabel: step.roleLabel,
          reassigned: tripEntries.some((entry) => entry.action === "admin:approval:reassign"),
          reapproval: tripEntries.some((entry) => PRICE_CHANGE.has(entry.action)) || (trip.approvalWorkflow?.round ?? 1) > 1,
        });
      }
    }

    // 2. Final decision (any decline is final; an approval is final once nobody else must approve).
    const decision = last((entry) => DECISION.test(entry.action));
    if (decision) {
      const outcome = DECISION.exec(decision.action)![1] === "decline" ? "declined" : "approved";
      const final = outcome === "declined" || !(trip.stage && APPROVAL_STAGES.has(trip.stage));
      if (final && decision.actorId !== trip.ownerId) {
        const note = typeof decision.payload?.note === "string" && decision.payload.note.trim() ? decision.payload.note.trim() : undefined;
        push(decision, reachable(trip.ownerId, trip), "owner", { kind: "approval-result", outcome, approverId: decision.actorId, ...(note ? { note } : {}) });
      }
    }

    // 3. Booking confirmed (simulated) once payment settled.
    const settled = last((entry) => entry.action === "stage:pay:settled");
    if (settled && trip.status === "booked") {
      const chargedZar = trip.paymentRecord?.chargedZar;
      push(settled, reachable(trip.ownerId, trip), "owner", { kind: "booking-confirmed", chargedZar });
      for (const travellerId of trip.travellerIds ?? []) {
        if (travellerId === trip.ownerId) continue;
        push(settled, reachable(travellerId, trip), "traveller", { kind: "booking-confirmed" });
      }
    }

    // 4. Something needs the owner's attention.
    const problem = last((entry) => entry.action.startsWith("ai:stage:soft-fail:") || PRICE_CHANGE.has(entry.action) || entry.action === "payment:failed");
    if (problem) {
      const owner = reachable(trip.ownerId, trip);
      if (problem.action.startsWith("ai:stage:soft-fail:")) {
        push(problem, owner, "owner", { kind: "action-needed", reason: "step-failed", stage: problem.action.slice("ai:stage:soft-fail:".length) });
      } else if (problem.action === "payment:failed") {
        push(problem, owner, "owner", { kind: "action-needed", reason: "payment-failed" });
      } else {
        const payload = (problem.payload ?? {}) as Record<string, unknown>;
        const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
        push(problem, owner, "owner", {
          kind: "action-needed",
          reason: "price-change",
          deltaZar: num(payload.deltaZar),
          cartTotalZar: num(payload.cartTotalZar),
          approvedCapZar: num(payload.approvedCapZar),
        });
      }
    }
  }
  return out;
}
