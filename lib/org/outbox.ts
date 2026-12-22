/**
 * E-mails about an approval gate written straight to the outbox, for events
 * lib/notify/rules does not map (overdue reminders, a gate moved to a
 * stand-in). They reuse the approval-request template with a subject prefix
 * and an opening line, and carry no approve link. Call inside db.tx, after
 * the audit entry the e-mail belongs to.
 */
import { db } from "../db/store";
import type { AuditLogEntry, OutboxNotification, Trip } from "../db/schema";
import { getPublicUrl } from "../server/config";
import { renderNotification } from "../notify/render";
import type { PlannedNotification } from "../notify/rules";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]!);

export interface GateEmail {
  trip: Trip;
  entry: AuditLogEntry;
  recipientId: string;
  stage: "approve" | "finance-approve";
  roleLabel: string;
  round: number;
  subjectPrefix: string;
  line: string;
  at: Date;
}

/** Queues the e-mail; returns false when the recipient cannot receive it (other organisation, deactivated, no address). */
export function queueGateEmail(mail: GateEmail): boolean {
  const recipient = db.state.users.find((user) => user.id === mail.recipientId);
  if (!recipient || recipient.orgId !== mail.trip.orgId || recipient.deactivatedAt || !recipient.email) return false;
  let publicUrl: string | null = null;
  try { publicUrl = getPublicUrl(); } catch { publicUrl = null; }
  const planned: PlannedNotification = {
    kind: "approval-request", auditId: mail.entry.id, tripId: mail.trip.id, orgId: mail.trip.orgId, recipientId: recipient.id, audience: "approver",
    detail: { kind: "approval-request", stage: mail.stage, roleLabel: mail.roleLabel, reassigned: false, reapproval: mail.round > 1 },
  };
  const email = renderNotification(planned, { trip: mail.trip, recipient, users: db.state.users, publicUrl });
  const at = mail.at.toISOString();
  const row: OutboxNotification = {
    id: `${mail.entry.id}:${recipient.id}`, orgId: mail.trip.orgId, kind: "approval-request", auditId: mail.entry.id, tripId: mail.trip.id,
    recipientId: recipient.id, to: recipient.email,
    subject: `${mail.subjectPrefix}${email.subject}`,
    text: `${mail.line}\n\n${email.text}`,
    html: email.html.replace(/(<body[^>]*>)/, `$1<p><strong>${escapeHtml(mail.line)}</strong></p>`),
    status: "pending", attempts: 0, nextAttemptAt: at, createdAt: at, updatedAt: at,
  };
  (db.state.notificationOutbox ??= []).push(row);
  return true;
}

/**
 * Address of a page of the single-page application, from SAFIRI_PUBLIC_URL;
 * null when it is not configured (then no links are written). Pages are hash
 * routes, as components/safiri/App.tsx reads them and lib/notify/render.ts
 * writes them: "/#trip/<id>", "/#approvals", "/#travel-desk".
 */
export function appLink(page: string): string | null {
  let publicUrl: string | null = null;
  try { publicUrl = getPublicUrl(); } catch { publicUrl = null; }
  return publicUrl ? `${publicUrl}/#${page.replace(/^[/#]+/, "")}` : null;
}
export const tripPage = (tripId: string) => `trip/${encodeURIComponent(tripId)}`;

export interface PersonEmail {
  orgId: string;
  /** The audit entry the e-mail belongs to; the row id is `<audit id>:<recipient>`, so it is sent once. */
  entry: AuditLogEntry;
  recipientId: string;
  /** Outbox kind (stored as-is; lib/db/schema.ts types the first four only). */
  kind: string;
  /** "" when the e-mail is about no single trip (the approver digest). */
  tripId: string;
  subject: string;
  /** Paragraphs of plain text; no amounts for travellers who are not the owner. */
  paragraphs: string[];
  /** Page of the app ("trip/TRIP-1", "approvals"; see appLink); made absolute when the site address is configured. */
  link?: string;
  at: Date;
}

/** Queues a plain e-mail to a person of the organisation; false when they cannot receive it. Call inside db.tx. */
export function queuePersonEmail(mail: PersonEmail): boolean {
  const recipient = db.state.users.find((user) => user.id === mail.recipientId);
  if (!recipient || recipient.orgId !== mail.orgId || recipient.deactivatedAt || !recipient.email) return false;
  const id = `${mail.entry.id}:${recipient.id}`;
  if ((db.state.notificationOutbox ?? []).some((row) => row.id === id)) return false;
  const url = mail.link ? appLink(mail.link) : null;
  const greeting = `Hello ${recipient.firstName},`;
  const paragraphs = [greeting, ...mail.paragraphs, url ? `Open in Safiri: ${url}` : "Open Safiri to see the details."];
  const at = mail.at.toISOString();
  const row = {
    id, orgId: mail.orgId, kind: mail.kind as OutboxNotification["kind"], auditId: mail.entry.id, tripId: mail.tripId,
    recipientId: recipient.id, to: recipient.email, subject: mail.subject,
    text: paragraphs.join("\n\n"),
    html: `<!doctype html><html><body>${[greeting, ...mail.paragraphs].map((line) => `<p>${escapeHtml(line).replace(/\n/g, "<br>")}</p>`).join("")}${url ? `<p><a href="${escapeHtml(url)}">Open in Safiri</a></p>` : "<p>Open Safiri to see the details.</p>"}</body></html>`,
    status: "pending", attempts: 0, nextAttemptAt: at, createdAt: at, updatedAt: at,
  } satisfies OutboxNotification;
  (db.state.notificationOutbox ??= []).push(row);
  return true;
}
