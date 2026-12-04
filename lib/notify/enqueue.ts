/**
 * Turn the audit entries of one transaction into outbox rows. Runs inside
 * `db.tx`, just before the commit, so the rows are written atomically with
 * the business change and vanish with it on rollback.
 */

import type { AuditLogEntry, OutboxNotification } from "../db/schema";
import type { DBState } from "../db/store";
import { getPublicUrl } from "../server/config";
import { notificationId, planNotifications } from "./rules";
import { renderNotification } from "./render";

/** Pure: the rows to add for these entries (already-present ids are skipped). */
export function buildOutboxRows(
  state: DBState,
  entries: AuditLogEntry[],
  options: { now: Date; publicUrl: string | null },
): OutboxNotification[] {
  const existing = new Set((state.notificationOutbox ?? []).map((row) => row.id));
  const at = options.now.toISOString();
  const rows: OutboxNotification[] = [];
  for (const planned of planNotifications(entries, state)) {
    const id = notificationId(planned.auditId, planned.recipientId);
    if (existing.has(id)) continue;
    existing.add(id);
    const trip = state.trips.find((candidate) => candidate.id === planned.tripId)!;
    const recipient = state.users.find((user) => user.id === planned.recipientId)!;
    const email = renderNotification(planned, { trip, recipient, users: state.users, publicUrl: options.publicUrl });
    rows.push({
      id,
      orgId: planned.orgId,
      kind: planned.kind,
      auditId: planned.auditId,
      tripId: planned.tripId,
      recipientId: planned.recipientId,
      to: recipient.email,
      ...email,
      status: "pending",
      attempts: 0,
      nextAttemptAt: at,
      createdAt: at,
      updatedAt: at,
    });
  }
  return rows;
}

let warned = false;

/**
 * Called by the store for every transaction that appended audit entries.
 * A fault here must not block approvals or bookings, so it is logged loudly
 * and the transaction goes on without those e-mails.
 */
export function enqueueForTransaction(state: DBState, entries: AuditLogEntry[]): number {
  if (!entries.length) return 0;
  let publicUrl: string | null = null;
  try {
    publicUrl = getPublicUrl();
  } catch (error) {
    if (!warned) console.error(`[safiri] ${(error as Error).message} E-mails are sent without links.`);
    warned = true;
  }
  try {
    const rows = buildOutboxRows(state, entries, { now: new Date(), publicUrl });
    if (rows.length) (state.notificationOutbox ??= []).push(...rows);
    return rows.length;
  } catch (error) {
    console.error(`[safiri] Could not queue notifications for ${entries.map((entry) => entry.id).join(", ")}: ${(error as Error).message}`);
    return 0;
  }
}
