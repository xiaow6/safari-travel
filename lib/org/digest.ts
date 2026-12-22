/**
 * Daily digest for approvers (round 10, G5): once a day, from the hour the
 * organisation sets (South African time), each approver with something
 * waiting gets one e-mail through the outbox:
 *   the approvals waiting for them (oldest first, with how long they waited
 *   and whether they are overdue), and the ticket prices the travel desk paid
 *   above tolerance that wait for their decision,
 * with links to the approvals inbox and to each trip. Approvers with nothing
 * waiting get nothing.
 *
 * Off by default (Organization.approvalDigest). Sent by the approval timer
 * (lib/org/timers.ts), which runs every minute. One audit entry per
 * organisation and day (approval:digest:sent, payload { day, recipients })
 * marks the day as done, so restarts and concurrent timers send it once;
 * the outbox row id is `<that audit id>:<approver>`.
 */
import type { ApprovalDigestSettings, User } from "../db/schema";
import { appendAudit, db } from "../db/store";
import { inboxItem, pendingApprovals } from "./approval-sla";
import { priceReviewsFor } from "./fulfilment";
import { appLink, queuePersonEmail, tripPage } from "./outbox";
import { FulfilmentError } from "./fulfilment";
import { dayText, randText } from "../expenses/types";

export const DIGEST_ACTION = "approval:digest:sent";
export const DEFAULT_HOUR = 7;
const SA_OFFSET_MS = 2 * 3_600_000;

const saDay = (now: Date) => new Date(now.getTime() + SA_OFFSET_MS).toISOString().slice(0, 10);
const saHour = (now: Date) => new Date(now.getTime() + SA_OFFSET_MS).getUTCHours();
const orgOf = (orgId: string) => db.state.organizations.find((org) => org.id === orgId);

export function digestSettings(orgId: string) {
  const saved = orgOf(orgId)?.approvalDigest;
  return { enabled: saved?.enabled ?? false, hour: saved?.hour ?? DEFAULT_HOUR, updatedAt: saved?.updatedAt ?? null, updatedBy: saved?.updatedBy ?? null, timeZone: "Africa/Johannesburg" as const };
}

/** PATCH { enabled?, hour?, updatedAt? }. Must run inside db.tx. */
export function updateDigestSettings(admin: User, body: Record<string, unknown>) {
  const extra = Object.keys(body).find((key) => !["enabled", "hour", "updatedAt"].includes(key));
  if (extra) throw new FulfilmentError(`Unknown setting "${extra}".`, 400, undefined, extra);
  const current = digestSettings(admin.orgId);
  if (body.updatedAt !== undefined && body.updatedAt !== current.updatedAt) throw new FulfilmentError("Someone else changed the digest settings; reload and try again.", 409, "settings_changed", undefined, { current });
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw new FulfilmentError("enabled must be true or false.", 400, undefined, "enabled");
  if (body.hour !== undefined && (typeof body.hour !== "number" || !Number.isInteger(body.hour) || body.hour < 0 || body.hour > 23)) throw new FulfilmentError("The hour must be a whole hour from 0 to 23.", 400, undefined, "hour");
  const next: ApprovalDigestSettings = { enabled: (body.enabled as boolean | undefined) ?? current.enabled, hour: (body.hour as number | undefined) ?? current.hour, updatedAt: new Date().toISOString(), updatedBy: admin.id };
  const changed = (["enabled", "hour"] as const).filter((key) => next[key] !== current[key]);
  orgOf(admin.orgId)!.approvalDigest = next;
  appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:approval-digest:update", subjectKind: "policy", subjectId: admin.orgId, payload: { enabled: next.enabled, hour: next.hour, changed } });
  return { settings: digestSettings(admin.orgId), changed };
}

const KIND_WORDS: Record<string, string> = { flight: "Flight", hotel: "Hotel", ground: "Ground transport", visa: "Visa", meal: "Meal" };

const waitingWords = (hours: number) => (hours < 1 ? "under an hour" : hours < 18 ? `${Math.round(hours)} working hour${Math.round(hours) === 1 ? "" : "s"}` : `${Math.round(hours / 9)} working days`);

/** What the approver's digest says today; null when nothing waits for them. */
export function digestFor(approver: User, now: Date) {
  const users = db.state.users;
  const nameOf = (id: string) => { const user = users.find((candidate) => candidate.id === id); return user ? `${user.firstName} ${user.lastName}` : "a colleague"; };
  const approvals = pendingApprovals(approver.orgId)
    .filter((item) => item.approverId === approver.id)
    .map((item) => inboxItem(item, now))
    .sort((a, b) => a.waitingSince.localeCompare(b.waitingSince))
    .map((item) => ({
      tripId: item.tripId, ownerName: item.ownerName ?? nameOf(item.ownerId), destination: item.destination, startDate: item.startDate, endDate: item.endDate,
      amountZar: item.amountZar, workingHoursWaited: item.workingHoursWaited, overdue: item.overdue, overdueWorkingHours: item.overdueWorkingHours,
      roleLabel: item.roleLabel, link: appLink(tripPage(item.tripId)),
    }));
  const prices = priceReviewsFor(approver).map((review) => ({ ...review, link: appLink(tripPage(review.tripId)) }));
  if (!approvals.length && !prices.length) return null;
  const overdue = approvals.filter((item) => item.overdue).length;
  const count = approvals.length + prices.length;
  const subject = `${count === 1 ? "1 decision waits" : `${count} decisions wait`} for you${overdue ? ` (${overdue} overdue)` : ""}`;
  const paragraphs = [
    `This is your daily summary from Safiri for ${dayText(saDay(now), { weekday: true })}.`,
    ...(approvals.length ? [
      `Trips waiting for your approval (${approvals.length}):`,
      approvals.map((item) => `• ${item.ownerName} to ${item.destination}, ${dayText(item.startDate)}: ${randText(item.amountZar)}; waiting ${waitingWords(item.workingHoursWaited)}${item.overdue ? ", overdue" : ""}.${item.link ? `\n  ${item.link}` : ""}`).join("\n"),
    ] : []),
    ...(prices.length ? [
      `Ticket prices above the approved amount (${prices.length}):`,
      prices.map((review) => `• ${KIND_WORDS[review.kind]} for ${review.ownerName ?? "a colleague"}'s trip to ${review.destination}, ${dayText(review.startDate)}: ${randText(review.paidZar)} paid, ${randText(review.approvedZar)} approved.${review.link ? `\n  ${review.link}` : ""}`).join("\n"),
    ] : []),
    "Sign in to Safiri to decide. Decisions are never made from this e-mail.",
  ];
  return { recipientId: approver.id, subject, paragraphs, approvals, prices, overdue, link: "approvals" };
}

const sentToday = (orgId: string, day: string) => db.state.auditLog.some((entry) => entry.orgId === orgId && entry.action === DIGEST_ACTION && (entry.payload as { day?: string }).day === day);

/** Organisations whose digest is due now and not sent today. Read-only. */
export function digestsDue(now: Date, orgId: string | null = null): string[] {
  const day = saDay(now);
  return db.state.organizations
    .filter((org) => (!orgId || org.id === orgId) && org.approvalDigest?.enabled && saHour(now) >= org.approvalDigest.hour && !sentToday(org.id, day))
    .map((org) => org.id);
}

/** Sends the due digests. Must run inside db.tx; returns the recipients per organisation. */
export function sendDigests(now: Date, orgId: string | null = null): Array<{ orgId: string; day: string; recipients: string[] }> {
  const out: Array<{ orgId: string; day: string; recipients: string[] }> = [];
  const day = saDay(now);
  for (const id of digestsDue(now, orgId)) {
    const digests = db.state.users
      .filter((user) => user.orgId === id && !user.deactivatedAt && user.email)
      .map((user) => digestFor(user, now))
      .filter((digest): digest is NonNullable<typeof digest> => digest !== null);
    const entry = appendAudit({ orgId: id, actorId: "system", actorKind: "system", action: DIGEST_ACTION, subjectKind: "notification", subjectId: `${id}:${day}`, payload: { day, recipients: digests.map((digest) => digest.recipientId) } });
    for (const digest of digests) {
      queuePersonEmail({ orgId: id, entry, recipientId: digest.recipientId, kind: "approval-digest", tripId: "", subject: digest.subject, paragraphs: digest.paragraphs, link: digest.link, at: now });
    }
    out.push({ orgId: id, day, recipients: digests.map((digest) => digest.recipientId) });
  }
  return out;
}
