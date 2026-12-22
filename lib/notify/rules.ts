/**
 * Which audit entries become e-mails, and for whom. Pure: the input is the
 * audit entries one transaction added and the state after it; nothing is
 * read from the environment or written anywhere.
 *
 *   approval-request   the trip now waits for a person's approval → that approver
 *   approval-result    a final approval decision (or any decline) → the owner
 *   booking-confirmed  payment settled, trip booked (simulated) → owner and travellers
 *   action-needed      a step failed / price changed / payment failed → the owner;
 *                      booking waits for traveller profiles → the owner and each traveller still missing something
 *   approval-overdue   an approval passed its due time (approval:sla:overdue) → that approver
 *   change-request     a change or cancellation of a booked trip waits for a decision → that approver
 *   change-result      the change or cancellation was carried out or declined → the owner
 *   profile-incomplete the traveller profile lacks what a booking needs → that person
 *   delegation         an approver handed approvals to a stand-in (or took them back) → both
 *   request-withdrawn  the owner withdrew a request that waited for a decision → that approver
 *
 * Within one transaction each (trip, kind, recipient) yields at most one
 * notification, tied to the latest audit entry that caused it. Across
 * transactions the id `<audit id>:<recipient>` keeps one event from reaching
 * a person twice.
 */

import type { AuditLogEntry, NotificationKind, Trip, User } from "../db/schema";

/**
 * Every template. lib/db/schema.ts types OutboxNotification.kind with the
 * first four only; the others are stored as-is (outbox rows are JSON) until
 * that type is widened.
 */
export type NotifyKind = NotificationKind | "approval-overdue" | "change-request" | "change-result" | "profile-incomplete" | "delegation" | "request-withdrawn";

/** Audit action of a withdrawn request (lib/pipeline/runner.ts WITHDRAW_ACTION). */
export const WITHDRAWN_ACTION = "trip:request:withdrawn";

/** Audit action lib/org writes once per overdue gate (lib/org/approval-sla.ts REMINDER_ACTION). */
export const OVERDUE_ACTION = "approval:sla:overdue";

/**
 * Audit actions for the profile-incomplete notice. The action names are the
 * profile owner's to choose; any entry with one of these actions, about a
 * user (subjectKind "user", or payload.userId), becomes the notice. Unknown
 * actions are ignored, so nothing is sent until the emitter exists.
 */
export const PROFILE_INCOMPLETE_ACTIONS = new Set(["profile:incomplete", "profile:incomplete-notice", "profile:reminder"]);

/**
 * Audit actions for stand-in delegation: payload { delegatorId, delegateId,
 * from?, until? }. "…:revoked"/"…:ended" tell both people it is over.
 */
export const DELEGATION_ACTIONS = new Set([
  "approval:delegation:created", "approval:delegation:set", "admin:approval:delegate",
  "approval:delegation:revoked", "approval:delegation:ended", "admin:approval:delegate:revoke",
]);
const DELEGATION_ENDS = /:(revoked|ended|revoke)$/;

export interface PlannedNotification {
  kind: NotifyKind;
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
  | { kind: "action-needed"; reason: "payment-failed" }
  | { kind: "action-needed"; reason: "profiles-incomplete"; missing: string[] }
  | { kind: "approval-overdue"; stage: "approve" | "finance-approve"; roleLabel: string; round: number; dueAt: string | null; workingHoursWaited: number | null }
  | {
    kind: "change-request"; stage: "approve" | "finance-approve"; roleLabel: string; changeRequestId: string; changeType: "change" | "cancellation";
    reason: string; currentTotalZar: number | null; proposedTotalZar: number | null; deltaZar: number | null; newStartDate?: string; newEndDate?: string;
  }
  | {
    kind: "change-result"; changeRequestId: string; changeType: "change" | "cancellation"; outcome: "completed" | "declined";
    approverId: string; note?: string; paymentDeltaZar?: number; paymentReference?: string;
  }
  | { kind: "profile-incomplete"; missing: string[]; tripId?: string }
  | { kind: "request-withdrawn"; stage: "approve" | "finance-approve"; roleLabel: string; reason?: string; byOwner: boolean; withdrawnBy: string }
  | { kind: "delegation"; role: "delegator" | "delegate"; delegatorId: string; delegateId: string; from?: string; until?: string; ended: boolean };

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

const finiteOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export function planNotifications(entries: AuditLogEntry[], state: RuleState): PlannedNotification[] {
  return [...planTripNotifications(entries, state), ...planPersonNotifications(entries, state)];
}

/**
 * Notices about a person rather than a trip: profile-incomplete and
 * delegation. `tripId` is the trip the entry names, or "" (outbox rows
 * keep the field).
 */
function planPersonNotifications(entries: AuditLogEntry[], state: RuleState): PlannedNotification[] {
  const out: PlannedNotification[] = [];
  const usersById = new Map(state.users.map((user) => [user.id, user]));
  const reachable = (id: unknown, orgId: string): User | undefined => {
    const user = typeof id === "string" ? usersById.get(id) : undefined;
    return user && user.orgId === orgId && !user.deactivatedAt && user.email ? user : undefined;
  };
  const push = (entry: AuditLogEntry, user: User | undefined, detail: NotificationDetail, tripId = "") => {
    if (!user || out.some((item) => item.auditId === entry.id && item.recipientId === user.id)) return;
    out.push({ kind: detail.kind, auditId: entry.id, tripId, orgId: entry.orgId, recipientId: user.id, audience: "owner", detail });
  };
  for (const entry of entries) {
    const payload = (entry.payload ?? {}) as Record<string, unknown>;
    if (PROFILE_INCOMPLETE_ACTIONS.has(entry.action)) {
      const subject = entry.subjectKind === "user" ? entry.subjectId : payload.userId;
      const tripId = typeof payload.tripId === "string" ? payload.tripId : entry.subjectKind === "trip" ? entry.subjectId : "";
      const missing = Array.isArray(payload.missing) ? payload.missing.filter((m): m is string => typeof m === "string") : [];
      push(entry, reachable(subject, entry.orgId), { kind: "profile-incomplete", missing, ...(tripId ? { tripId } : {}) }, tripId);
    } else if (DELEGATION_ACTIONS.has(entry.action)) {
      const delegatorId = typeof payload.delegatorId === "string" ? payload.delegatorId : undefined;
      const delegateId = typeof payload.delegateId === "string" ? payload.delegateId : undefined;
      if (!delegatorId || !delegateId) continue;
      const base = {
        delegatorId, delegateId, ended: DELEGATION_ENDS.test(entry.action),
        ...(typeof payload.from === "string" ? { from: payload.from } : {}),
        ...(typeof payload.until === "string" ? { until: payload.until } : {}),
      };
      push(entry, reachable(delegateId, entry.orgId), { kind: "delegation", role: "delegate", ...base });
      if (entry.actorId !== delegatorId) push(entry, reachable(delegatorId, entry.orgId), { kind: "delegation", role: "delegator", ...base });
    }
  }
  return out;
}

function planTripNotifications(entries: AuditLogEntry[], state: RuleState): PlannedNotification[] {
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

    const pendingChange = (trip.changeRequests ?? []).find((request) => request.status === "pending");

    // 1. Waiting for someone's approval (of the trip, or of a change to it).
    const trigger = last((entry) => REQUEST_TRIGGERS.has(entry.action));
    if (trigger && trip.stage && APPROVAL_STAGES.has(trip.stage) && trip.status !== "cancelled") {
      const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === trip.stage);
      if (step && pendingChange) {
        push(trigger, reachable(step.actorId, trip), "approver", {
          kind: "change-request",
          stage: trip.stage as "approve" | "finance-approve",
          roleLabel: step.roleLabel,
          changeRequestId: pendingChange.id,
          changeType: pendingChange.type,
          reason: pendingChange.reason,
          currentTotalZar: finiteOrNull(pendingChange.currentTotalZar),
          proposedTotalZar: finiteOrNull(pendingChange.proposedTotalZar),
          deltaZar: finiteOrNull(pendingChange.deltaZar),
          ...(pendingChange.newStartDate ? { newStartDate: pendingChange.newStartDate } : {}),
          ...(pendingChange.newEndDate ? { newEndDate: pendingChange.newEndDate } : {}),
        });
      } else if (step) {
        push(trigger, reachable(step.actorId, trip), "approver", {
          kind: "approval-request",
          stage: trip.stage as "approve" | "finance-approve",
          roleLabel: step.roleLabel,
          reassigned: tripEntries.some((entry) => entry.action === "admin:approval:reassign"),
          reapproval: tripEntries.some((entry) => PRICE_CHANGE.has(entry.action)) || (trip.approvalWorkflow?.round ?? 1) > 1,
        });
      }
    }

    // 1b. An approval passed its due time: one reminder per gate, round and approver (lib/org).
    for (const entry of tripEntries.filter((candidate) => candidate.action === OVERDUE_ACTION)) {
      const payload = (entry.payload ?? {}) as Record<string, unknown>;
      const stage = payload.stage === "finance-approve" ? "finance-approve" : "approve";
      const approverId = typeof payload.approverId === "string" ? payload.approverId : undefined;
      const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === stage);
      push(entry, reachable(approverId, trip), "approver", {
        kind: "approval-overdue", stage, roleLabel: step?.roleLabel ?? "approver",
        round: typeof payload.round === "number" ? payload.round : trip.approvalWorkflow?.round ?? 1,
        dueAt: typeof payload.dueAt === "string" ? payload.dueAt : null,
        workingHoursWaited: finiteOrNull(payload.workingHoursWaited),
      });
    }

    // 1d. The owner (or their delegate) withdrew a request: the approver it waited on is told.
    for (const entry of tripEntries.filter((candidate) => candidate.action === WITHDRAWN_ACTION)) {
      const payload = (entry.payload ?? {}) as Record<string, unknown>;
      const approverId = typeof payload.approverId === "string" ? payload.approverId : undefined;
      if (!approverId || approverId === entry.actorId) continue;
      push(entry, reachable(approverId, trip), "approver", {
        kind: "request-withdrawn",
        stage: payload.stage === "finance-approve" ? "finance-approve" : "approve",
        roleLabel: typeof payload.roleLabel === "string" ? payload.roleLabel : "approver",
        ...(typeof payload.reason === "string" && payload.reason.trim() ? { reason: payload.reason.trim() } : {}),
        byOwner: entry.actorId === trip.ownerId,
        withdrawnBy: entry.actorId,
      });
    }

    // 1c. A change or cancellation was decided: the owner hears the outcome, not a generic approval result.
    const changeOutcome = last((entry) => entry.action === "trip:change:completed" || entry.action === "trip:change:declined");
    if (changeOutcome) {
      const payload = (changeOutcome.payload ?? {}) as Record<string, unknown>;
      const request = (trip.changeRequests ?? []).find((candidate) => candidate.id === payload.changeRequestId);
      const completed = changeOutcome.action === "trip:change:completed";
      const approverId = (completed ? (typeof payload.approvedBy === "string" ? payload.approvedBy : undefined) : changeOutcome.actorId) ?? request?.decidedBy ?? "";
      const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : request?.note;
      if (approverId !== trip.ownerId) {
        push(changeOutcome, reachable(trip.ownerId, trip), "owner", {
          kind: "change-result",
          changeRequestId: String(payload.changeRequestId ?? request?.id ?? ""),
          changeType: (payload.type === "cancellation" || request?.type === "cancellation") ? "cancellation" : "change",
          outcome: completed ? "completed" : "declined",
          approverId,
          ...(note ? { note } : {}),
          ...(completed && finiteOrNull(payload.paymentDeltaZar) !== null ? { paymentDeltaZar: payload.paymentDeltaZar as number } : {}),
          ...(completed && typeof payload.paymentReference === "string" ? { paymentReference: payload.paymentReference } : {}),
        });
      }
    }

    // 2. Final decision (any decline is final; an approval is final once nobody else must approve).
    //    Decisions on a change request are reported by 1c instead.
    const decision = last((entry) => DECISION.test(entry.action) && !(entry.payload as Record<string, unknown> | undefined)?.changeRequestId);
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

    // 4a. Booking waits for traveller profiles (lib/pipeline/readiness.ts): owner and the travellers concerned.
    const hold = last((entry) => entry.action === "trip:profiles:hold");
    if (hold && trip.profileHold) {
      const gaps = (((hold.payload ?? {}) as Record<string, unknown>).travellers ?? []) as Array<{ travellerId: string; missing: string[] }>;
      for (const gap of gaps) {
        if (gap.travellerId === trip.ownerId) continue;
        push(hold, reachable(gap.travellerId, trip), "traveller", { kind: "action-needed", reason: "profiles-incomplete", missing: [...gap.missing] });
      }
      push(hold, reachable(trip.ownerId, trip), "owner", { kind: "action-needed", reason: "profiles-incomplete", missing: gaps.find((gap) => gap.travellerId === trip.ownerId)?.missing ?? [] });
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
