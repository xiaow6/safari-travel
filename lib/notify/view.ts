/** What the admin API shows of an outbox row (no message bodies). */
import type { OutboxNotification } from "../db/schema";

export function notificationView(row: OutboxNotification) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    to: row.to,
    recipientId: row.recipientId,
    tripId: row.tripId,
    auditId: row.auditId,
    subject: row.subject,
    attempts: row.attempts,
    nextAttemptAt: row.status === "pending" ? row.nextAttemptAt : null,
    lastError: row.lastError ?? null,
    transport: row.transport ?? null,
    manualRetries: row.manualRetries ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sentAt: row.sentAt ?? null,
  };
}
