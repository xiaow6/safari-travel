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
