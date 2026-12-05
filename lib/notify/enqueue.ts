/**
 * Turn the audit entries of one transaction into outbox rows. Runs inside
 * `db.tx`, just before the commit, so the rows are written atomically with
 * the business change and vanish with it on rollback.
 */

import type { AuditLogEntry, NotificationKind, OutboxNotification } from "../db/schema";
import type { DBState } from "../db/store";
import { getPublicUrl } from "../server/config";
import { notificationId, planNotifications } from "./rules";
import { renderNotification } from "./render";

/**
 * Pure: the rows to add for these entries, and rows to rewrite in place.
 * Already-present ids are skipped, except one case: lib/org writes its
 * overdue reminder straight into the outbox with the approval-request
 * template (same id, same transaction); while that row is unsent it is
 * replaced by the approval-overdue template.
 */
export function buildOutboxChanges(
  state: DBState,
  entries: AuditLogEntry[],
  options: { now: Date; publicUrl: string | null },
): { added: OutboxNotification[]; replaced: OutboxNotification[] } {
  const current = new Map((state.notificationOutbox ?? []).map((row) => [row.id, row]));
  const seen = new Set<string>();
  const at = options.now.toISOString();
  const added: OutboxNotification[] = [];
  const replaced: OutboxNotification[] = [];
  for (const planned of planNotifications(entries, state)) {
    const id = notificationId(planned.auditId, planned.recipientId);
    if (seen.has(id)) continue;
    seen.add(id);
    const existing = current.get(id);
    const rewrite = existing && planned.kind === "approval-overdue" && (existing.kind as string) !== "approval-overdue" && existing.status === "pending" && existing.attempts === 0;
    if (existing && !rewrite) continue;
    const trip = state.trips.find((candidate) => candidate.id === planned.tripId);
    const recipient = state.users.find((user) => user.id === planned.recipientId)!;
    const email = renderNotification(planned, { trip, recipient, users: state.users, publicUrl: options.publicUrl });
    const row: OutboxNotification = {
      id,
      orgId: planned.orgId,
      // See NotifyKind: the schema type lists the first four kinds only.
      kind: planned.kind as NotificationKind,
      auditId: planned.auditId,
      tripId: planned.tripId,
      recipientId: planned.recipientId,
      to: recipient.email,
      ...email,
      status: "pending",
      attempts: 0,
      nextAttemptAt: existing?.nextAttemptAt ?? at,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    };
    (rewrite ? replaced : added).push(row);
  }
  return { added, replaced };
}

/** Pure: only the rows to add (see buildOutboxChanges). */
export function buildOutboxRows(state: DBState, entries: AuditLogEntry[], options: { now: Date; publicUrl: string | null }): OutboxNotification[] {
  return buildOutboxChanges(state, entries, options).added;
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
    const { added, replaced } = buildOutboxChanges(state, entries, { now: new Date(), publicUrl });
    const outbox = (state.notificationOutbox ??= []);
    for (const row of replaced) {
      const index = outbox.findIndex((candidate) => candidate.id === row.id);
      if (index >= 0) outbox[index] = row;
    }
    if (added.length) outbox.push(...added);
    return added.length + replaced.length;
  } catch (error) {
    console.error(`[safiri] Could not queue notifications for ${entries.map((entry) => entry.id).join(", ")}: ${(error as Error).message}`);
    return 0;
  }
}
