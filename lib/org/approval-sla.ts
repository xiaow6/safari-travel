/**
 * Approval due times. An organisation sets how many working hours an
 * approval may wait (lib/org/working-time.ts decides what counts as working
 * time). Each approval gate waiting on a person gets a due time; once it is
 * overdue the approver gets one reminder e-mail through the outbox. Nothing
 * is approved, declined or escalated automatically.
 *
 * Times use the real clock: the moment an approval started waiting comes
 * from the audit log, which records real time even in the demonstration.
 */
import { appendAudit, db } from "../db/store";
import type { AuditLogEntry, OutboxNotification, Trip, User } from "../db/schema";
import { getPublicUrl } from "../server/config";
import { renderNotification } from "../notify/render";
import type { PlannedNotification } from "../notify/rules";
import type { ApprovalSlaSettings } from "./types";
import { addWorkingHours, CALENDAR_NOTE, DEFAULT_WORKING_DAY, HOLIDAY_LIST_YEARS, workingHoursBetween } from "./working-time";

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export const MAX_SLA_HOURS = 720;

export function slaSettings(orgId: string): ApprovalSlaSettings | null {
  return db.state.organizations.find((org) => org.id === orgId)?.approvalSla ?? null;
}

export function slaView(orgId: string) {
  const sla = slaSettings(orgId);
  return {
    enabled: !!sla,
    workingHours: sla?.workingHours ?? null,
    dayStartHour: sla?.dayStartHour ?? DEFAULT_WORKING_DAY.startHour,
    dayEndHour: sla?.dayEndHour ?? DEFAULT_WORKING_DAY.endHour,
    remind: sla?.remind ?? true,
    timeZone: "Africa/Johannesburg (UTC+2)",
    calendar: { note: CALENDAR_NOTE, holidayListYears: HOLIDAY_LIST_YEARS },
    automaticDecisions: false,
    updatedAt: sla?.updatedAt ?? null,
    updatedBy: sla?.updatedBy ?? null,
  };
}

const KEYS = ["workingHours", "dayStartHour", "dayEndHour", "remind"] as const;

/**
 * PATCH body: { workingHours?: number | null, dayStartHour?, dayEndHour?, remind? }.
 * workingHours null switches due times off. Must run inside db.tx.
 */
export function applySlaPatch(orgId: string, body: Record<string, unknown>, adminId: string):
  { error: string; field: string } | { from: ApprovalSlaSettings | null; to: ApprovalSlaSettings | null } {
  const extra = Object.keys(body).find((key) => !(KEYS as readonly string[]).includes(key));
  if (extra) return { error: `Unknown field: ${extra}.`, field: extra };
  if (Object.keys(body).length === 0) return { error: "Send at least one setting.", field: "workingHours" };
  const org = db.state.organizations.find((candidate) => candidate.id === orgId);
  if (!org) return { error: "organisation not found", field: "orgId" };
  const from = org.approvalSla ? structuredClone(org.approvalSla) : null;
  if (body.workingHours === null) {
    const otherKeys = Object.keys(body).filter((key) => key !== "workingHours");
    if (otherKeys.length) return { error: "workingHours: null switches due times off; send it alone.", field: otherKeys[0] };
    delete org.approvalSla;
    return { from, to: null };
  }
  const next = {
    workingHours: from?.workingHours, dayStartHour: from?.dayStartHour ?? DEFAULT_WORKING_DAY.startHour,
    dayEndHour: from?.dayEndHour ?? DEFAULT_WORKING_DAY.endHour, remind: from?.remind ?? true,
  };
  if (body.workingHours !== undefined) {
    const hours = body.workingHours;
    if (typeof hours !== "number" || !Number.isFinite(hours) || hours <= 0 || hours > MAX_SLA_HOURS || Math.abs(hours * 4 - Math.round(hours * 4)) > 1e-9) {
      return { error: `workingHours must be above 0 and at most ${MAX_SLA_HOURS}, in quarter hours (or null to switch off).`, field: "workingHours" };
    }
    next.workingHours = hours;
  }
  for (const key of ["dayStartHour", "dayEndHour"] as const) {
    if (body[key] === undefined) continue;
    const value = body[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 24) return { error: `${key} must be a whole hour from 0 to 24.`, field: key };
    next[key] = value;
  }
  if (next.dayEndHour <= next.dayStartHour) return { error: "dayEndHour must be after dayStartHour.", field: "dayEndHour" };
  if (body.remind !== undefined) {
    if (typeof body.remind !== "boolean") return { error: "remind must be true or false.", field: "remind" };
    next.remind = body.remind;
  }
  if (next.workingHours === undefined) return { error: "workingHours is required to switch due times on.", field: "workingHours" };
  const to: ApprovalSlaSettings = { workingHours: next.workingHours, dayStartHour: next.dayStartHour, dayEndHour: next.dayEndHour, remind: next.remind };
  const same = from && KEYS.every((key) => from[key] === to[key]);
  if (!same) org.approvalSla = { ...to, updatedAt: new Date().toISOString(), updatedBy: adminId };
  return { from, to: same ? from : to };
}

/* ------------------------------------------------------------------ */
/* Pending approvals                                                   */
/* ------------------------------------------------------------------ */

const APPROVAL_STAGES = new Set(["approve", "finance-approve"]);
/** Audit actions after which a trip starts (again) waiting at the first approval gate. */
const WAIT_STARTS = new Set([
  "approval:route:resolved", "approval:route:re-resolved", "stage:plan:confirm",
  "approval:self-service:escalated", "pipeline:reroute:reapproval", "stage:pay:reroute-reapproval",
]);
export const REMINDER_ACTION = "approval:sla:overdue";

export interface PendingApproval {
  trip: Trip;
  stage: "approve" | "finance-approve";
  approverId: string;
  roleLabel: string;
  round: number;
  waitingSince: string;
}

const tripAudit = (tripId: string): AuditLogEntry[] => db.state.auditLog.filter((entry) => entry.subjectKind === "trip" && entry.subjectId === tripId);

/** When the current gate started waiting. */
function waitingSince(trip: Trip, stage: "approve" | "finance-approve", round: number, audit: AuditLogEntry[]): string {
  if (stage === "finance-approve") {
    const first = [...trip.approvals].reverse().find((decision) => decision.stepId === "approve" && (decision.round ?? 1) === round);
    if (first) return first.decidedAt;
    const entry = [...audit].reverse().find((candidate) => candidate.action === "stage:approve:approve");
    if (entry) return entry.at;
  } else {
    const entry = [...audit].reverse().find((candidate) => WAIT_STARTS.has(candidate.action));
    if (entry) return entry.at;
  }
  return trip.updatedAt;
}

/** Every approval gate in the organisation that waits on a person. */
export function pendingApprovals(orgId: string | null): PendingApproval[] {
  const out: PendingApproval[] = [];
  for (const trip of db.state.trips) {
    if (orgId && trip.orgId !== orgId) continue;
    if (!trip.stage || !APPROVAL_STAGES.has(trip.stage) || trip.status === "cancelled") continue;
    const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === trip.stage);
    if (!step) continue;
    const stage = trip.stage as PendingApproval["stage"];
    const round = trip.approvalWorkflow?.round ?? 1;
    out.push({ trip, stage, approverId: step.actorId, roleLabel: step.roleLabel, round, waitingSince: waitingSince(trip, stage, round, tripAudit(trip.id)) });
  }
  return out;
}

function reminderEntry(item: PendingApproval): AuditLogEntry | undefined {
  return tripAudit(item.trip.id).find((entry) => {
    const payload = (entry.payload ?? {}) as Record<string, unknown>;
    return entry.action === REMINDER_ACTION && payload.stage === item.stage && payload.round === item.round && payload.approverId === item.approverId;
  });
}

const nameOf = (users: User[], id: string) => {
  const user = users.find((candidate) => candidate.id === id);
  return user ? `${user.firstName} ${user.lastName}` : null;
};

const cartTotal = (trip: Trip) => trip.bookings.reduce((sum, leg) => sum + (Number.isFinite(leg.amountZar) ? leg.amountZar : 0), 0) || trip.totalZar || 0;

/** One inbox row. dueAt/overdue are null when the organisation has no due time set. */
export function inboxItem(item: PendingApproval, now: Date) {
  const sla = slaSettings(item.trip.orgId);
  const day = sla ? { startHour: sla.dayStartHour, endHour: sla.dayEndHour } : DEFAULT_WORKING_DAY;
  const since = new Date(item.waitingSince);
  const dueAt = sla ? addWorkingHours(since, sla.workingHours, day) : null;
  const waited = workingHoursBetween(since, now, day);
  const reminder = reminderEntry(item);
  const users = db.state.users;
  return {
    tripId: item.trip.id,
    stage: item.stage,
    roleLabel: item.roleLabel,
    round: item.round,
    approverId: item.approverId,
    approverName: nameOf(users, item.approverId),
    ownerId: item.trip.ownerId,
    ownerName: nameOf(users, item.trip.ownerId),
    travellerIds: item.trip.travellerIds,
    origin: item.trip.origin ?? null,
    destination: item.trip.destination,
    startDate: item.trip.startDate,
    endDate: item.trip.endDate,
    routeType: item.trip.approvalWorkflow?.kind ?? "single",
    amountZar: cartTotal(item.trip),
    waitingSince: item.waitingSince,
    workingHoursWaited: waited,
    dueAt: dueAt ? dueAt.toISOString() : null,
    overdue: dueAt ? now.getTime() > dueAt.getTime() : false,
    overdueWorkingHours: dueAt && now.getTime() > dueAt.getTime() ? workingHoursBetween(dueAt, now, day) : 0,
    reminderSentAt: reminder?.at ?? null,
  };
}

export type InboxItem = ReturnType<typeof inboxItem>;

/* ------------------------------------------------------------------ */
/* Reminders                                                           */
/* ------------------------------------------------------------------ */

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]!);

/**
 * Overdue approvals of an organisation (or all, with null) whose approver has
 * not had a reminder for this gate, round and approver yet. Read-only.
 */
export function remindersDue(orgId: string | null, now: Date): PendingApproval[] {
  return pendingApprovals(orgId).filter((item) => {
    const sla = slaSettings(item.trip.orgId);
    if (!sla?.remind) return false;
    return inboxItem(item, now).overdue && !reminderEntry(item);
  });
}

/**
 * Send one reminder per overdue approval: an audit entry (which also marks it
 * as sent) and an outbox e-mail to the approver. Must run inside db.tx; call
 * remindersDue first to skip the transaction when there is nothing to send.
 * The e-mail uses the existing approval-request template with an "Overdue"
 * subject and an opening line; it has no approve button.
 */
export function sendOverdueReminders(orgId: string | null, now: Date): string[] {
  const sent: string[] = [];
  let publicUrl: string | null = null;
  try { publicUrl = getPublicUrl(); } catch { publicUrl = null; }
  for (const item of remindersDue(orgId, now)) {
    const row = inboxItem(item, now);
    const entry = appendAudit({
      orgId: item.trip.orgId, actorId: "SYSTEM", actorKind: "system", action: REMINDER_ACTION,
      subjectKind: "trip", subjectId: item.trip.id,
      payload: { stage: item.stage, round: item.round, approverId: item.approverId, dueAt: row.dueAt, workingHoursWaited: row.workingHoursWaited },
    });
    const recipient = db.state.users.find((user) => user.id === item.approverId);
    if (recipient && recipient.orgId === item.trip.orgId && !recipient.deactivatedAt && recipient.email && entry) {
      const planned: PlannedNotification = {
        kind: "approval-request", auditId: entry.id, tripId: item.trip.id, orgId: item.trip.orgId, recipientId: recipient.id, audience: "approver",
        detail: { kind: "approval-request", stage: item.stage, roleLabel: item.roleLabel, reassigned: false, reapproval: (item.round ?? 1) > 1 },
      };
      const email = renderNotification(planned, { trip: item.trip, recipient, users: db.state.users, publicUrl });
      const line = `Reminder: this approval was due by ${row.dueAt} and is now overdue. Nothing happens automatically; it waits for your decision.`;
      const at = now.toISOString();
      const outbox: OutboxNotification = {
        id: `${entry.id}:${recipient.id}`, orgId: item.trip.orgId, kind: "approval-request", auditId: entry.id, tripId: item.trip.id,
        recipientId: recipient.id, to: recipient.email,
        subject: `Overdue: ${email.subject}`,
        text: `${line}\n\n${email.text}`,
        html: email.html.replace(/(<body[^>]*>)/, `$1<p><strong>${escapeHtml(line)}</strong></p>`),
        status: "pending", attempts: 0, nextAttemptAt: at, createdAt: at, updatedAt: at,
      };
      (db.state.notificationOutbox ??= []).push(outbox);
    }
    sent.push(item.trip.id);
  }
  return sent;
}
