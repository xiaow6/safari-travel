/**
 * The approval timer: one call that a periodic job (lib/notify/worker.ts or
 * instrumentation.ts) makes, for example every minute:
 *
 *   await runApprovalTimers(new Date());
 *
 * It sends overdue reminders (once per gate, round and approver), the
 * approvers' daily digest when the organisation has it on (lib/org/digest.ts), and moves
 * pending gates of approvers who are away to their stand-ins. It opens a
 * transaction only when there is something to do, so an idle call costs a
 * read of the state. Safe to call repeatedly and concurrently: the work is
 * re-evaluated inside the transaction and every effect is recorded in the
 * audit log, which is what stops it from repeating. The approvals inbox
 * calls it too, on every read.
 */
import { db } from "../db/store";
import { remindersDue, sendOverdueReminders } from "./approval-sla";
import { digestsDue, sendDigests } from "./digest";
import { absenceNow, moveGatesToStandIns, standInMovesDue, type GateMove, type GateSkip } from "./out-of-office";

export interface ApprovalTimerResult { reminders: string[]; moved: GateMove[]; skipped: GateSkip[]; digests: Array<{ orgId: string; day: string; recipients: string[] }> }

export async function runApprovalTimers(now: Date = new Date(), orgId: string | null = null): Promise<ApprovalTimerResult> {
  const result: ApprovalTimerResult = { reminders: [], moved: [], skipped: [], digests: [] };
  const absenceAt = absenceNow();
  const due = standInMovesDue(orgId, absenceAt);
  // Stand-ins first, so a reminder for an overdue gate goes to whoever holds it now.
  if (due.moves.length || due.skips.length) {
    const moved = await db.tx(() => moveGatesToStandIns(orgId, absenceAt));
    result.moved = moved.moved;
    result.skipped = moved.skipped;
  }
  if (remindersDue(orgId, now).length) result.reminders = await db.tx(() => sendOverdueReminders(orgId, now));
  // The approvers' daily digest, once a day from the organisation's hour (off by default).
  if (digestsDue(now, orgId).length) result.digests = await db.tx(() => sendDigests(now, orgId));
  return result;
}
