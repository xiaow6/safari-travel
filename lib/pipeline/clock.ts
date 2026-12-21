/**
 * The business clock: the one source for business facts (approval and
 * decision times, payment settlement, refunds, submission, justification and
 * change-request times, quote issue and expiry, reservation holds and
 * cancellations, simulated delivery).
 *
 *   real calendar   the real clock (live model mode, required sign-in, or
 *                   SAFIRI_CALENDAR=real; see ./calendar.ts).
 *   demo calendar   the demo calendar (getDemoNow(), SAFIRI_DEMO_DATE at 09:00
 *                   UTC) plus one second per audit entry written so far.
 *
 * The demo rule keeps a demonstration on its own calendar (a trip paid in
 * the demonstration is paid in September, not on the day of the demo) while
 * the clock still moves forward: every business step writes an audit entry,
 * so two decisions are never at the same instant and their order is kept.
 * The same seed and the same steps give the same times, so replays compare
 * equal. A long session drifts by one second per audited step (about 2.8
 * hours per 10,000 entries).
 *
 * Operational timestamps stay on the real clock: audit entry times, ids,
 * createdAt / updatedAt, stage run times (ranAt, durationMs), conversation
 * turns, settings `updatedAt` (also the version token against lost updates)
 * and export DTSTAMP.
 */
import { db } from "../db/store";
import { getDemoNow } from "../server/config";
import { usesDemoCalendar } from "./calendar";

let override: (() => number) | undefined;

export function businessNowMs(): number {
  if (override) return override();
  if (!usesDemoCalendar()) return Date.now();
  return getDemoNow().getTime() + db.state.auditLog.length * 1000;
}

export const businessNowIso = (): string => new Date(businessNowMs()).toISOString();

/** The business day, YYYY-MM-DD. */
export const businessToday = (): string => businessNowIso().slice(0, 10);

/**
 * Tests only: replace the business clock (for example to move past a quote's
 * expiry). Pass nothing to restore it.
 */
export function setBusinessClock(now?: () => number): void {
  override = now;
}
