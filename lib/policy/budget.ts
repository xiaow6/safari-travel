/**
 * A cost centre's budget position (round 11, Y1): the one figure every
 * budget check and "budget left" line uses.
 *
 *   spent      settled payments + additional charges − refunds of its trips
 *              in the budget's financial year: lib/org/financial-year.ts
 *              costCentreSpend, the figure the admin Cost centres page and
 *              Reports show. The stored CostCentre.spentZarFy is not read.
 *   committed  trips charged to it that have every approval they need but no
 *              payment yet (stage search, book or pay, not cancelled), at
 *              their current total. Counted only while the budget's year is
 *              the current financial year. They move to "spent" when paid.
 *   remaining  budget − spent − committed.
 *
 * `excludeTripId` leaves one trip out of "committed", so a trip that is being
 * checked again is not counted against itself.
 */
import type { CostCentre, Trip } from "../db/schema";
import { db } from "../db/store";
import { businessNowMs } from "../pipeline/clock";
import { costCentreSpend, financialYearOf } from "../org/financial-year";

/** Stages between the last approval and the payment. */
const COMMITTED_STAGES = new Set(["search", "book", "pay"]);

export interface BudgetPosition {
  costCentreId: string;
  budgetZar: number;
  spentZar: number;
  committedZar: number;
  /** Trips counted in committedZar. */
  committedTripIds: string[];
  remainingZar: number;
  fiscalYear: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Whether a trip is approved for its cost centre but not yet paid. */
export function isCommitted(trip: Trip): boolean {
  return (trip.pipeline ?? "booking") === "booking"
    && !trip.paymentRecord
    && trip.status !== "cancelled"
    && COMMITTED_STAGES.has(trip.stage ?? "plan");
}

export function budgetPosition(centre: CostCentre, opts: { excludeTripId?: string; nowMs?: number } = {}): BudgetPosition {
  const spent = costCentreSpend(centre).spentZar;
  const current = centre.fiscalYear === financialYearOf(centre.orgId, opts.nowMs ?? businessNowMs());
  const committed = current
    ? db.state.trips.filter((trip) => trip.orgId === centre.orgId && trip.costCentreId === centre.id && trip.id !== opts.excludeTripId && isCommitted(trip))
    : [];
  const committedZar = round2(committed.reduce((sum, trip) => sum + (trip.totalZar || 0), 0));
  return {
    costCentreId: centre.id,
    budgetZar: centre.budgetZarFy,
    spentZar: round2(spent),
    committedZar,
    committedTripIds: committed.map((trip) => trip.id),
    remainingZar: round2(centre.budgetZarFy - spent - committedZar),
    fiscalYear: centre.fiscalYear,
  };
}

/** The position of a cost centre by id; null when there is no such centre. */
export function budgetPositionFor(costCentreId: string | undefined, opts: { excludeTripId?: string; nowMs?: number } = {}): BudgetPosition | null {
  const centre = costCentreId ? db.state.costCentres.find((c) => c.id === costCentreId) : undefined;
  return centre ? budgetPosition(centre, opts) : null;
}
