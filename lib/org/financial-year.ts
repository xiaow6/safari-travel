/**
 * Financial year and cost centre spend (round 11, X1).
 *
 * Financial year: twelve months starting in the organisation's
 * `financialYearStartMonth` (1–12, default 1 = January; set by an
 * administrator through PATCH /api/admin/organisation). A year is named by
 * the calendar year in which it ends: with a March start, financial year
 * 2027 runs March 2026 – February 2027; with the default January start it
 * is the calendar year. A cost centre's `fiscalYear` names the year its
 * budget is for. Months are cut in South African time, as Reports does.
 *
 * Spend against a budget: the payment movements of the organisation's
 * booking trips charged to that cost centre (trip.costCentreId) whose month
 * falls in the financial year: original charges, additional charges, less
 * refunds; cancelled trips without a refund record left out. This is exactly
 * what Reports counts as spend (lib/reports/summary.ts movementsIn), so a
 * cost centre's figure equals the Reports cost-centre row for the same
 * months. Expense claims are reimbursements of the traveller's own spending
 * and are not part of either. The stored CostCentre.spentZarFy is a seed
 * estimate and is not used.
 */
import type { CostCentre } from "../db/schema";
import { db } from "../db/store";
import { addMonths, makePeriod, movementsIn, saMonth, type ReportPeriod } from "../reports/summary";

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function financialYearStartMonth(orgId: string): number {
  const month = db.state.organizations.find((org) => org.id === orgId)?.financialYearStartMonth;
  return Number.isInteger(month) && month! >= 1 && month! <= 12 ? month! : 1;
}

/** The months (YYYY-MM) of financial year `year` (named by the year it ends). */
export function financialYearMonths(orgId: string, year: number): string[] {
  const start = financialYearStartMonth(orgId);
  const first = start === 1 ? `${year}-01` : `${year - 1}-${String(start).padStart(2, "0")}`;
  return Array.from({ length: 12 }, (_, index) => addMonths(first, index));
}

/** The financial year that contains an instant (South African time). */
export function financialYearOf(orgId: string, nowMs = Date.now()): number {
  const month = saMonth(new Date(nowMs).toISOString())!;
  const [year, m] = month.split("-").map(Number);
  const start = financialYearStartMonth(orgId);
  return start === 1 || m < start ? year : year + 1;
}

/** "January – December 2026", "March 2026 – February 2027". */
export function financialYearLabel(orgId: string, year: number): string {
  const months = financialYearMonths(orgId, year);
  const name = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
  const [first, last] = [months[0], months[11]];
  return first.slice(0, 4) === last.slice(0, 4) ? `${MONTH_NAMES[Number(first.slice(5, 7)) - 1]} – ${name(last)}` : `${name(first)} – ${name(last)}`;
}

/** Spend charged to one cost centre in its budget's financial year. */
export function costCentreSpend(centre: CostCentre) {
  const months = financialYearMonths(centre.orgId, centre.fiscalYear);
  const movements = movementsIn(db.state, centre.orgId, new Set(months)).filter((movement) => movement.trip.costCentreId === centre.id);
  const cents = movements.reduce((sum, movement) => sum + movement.cents, 0);
  return {
    spentZar: cents / 100,
    tripCount: new Set(movements.map((movement) => movement.trip.id)).size,
    from: months[0],
    to: months[11],
  };
}

/**
 * The current financial year up to and including the current month (South
 * African time): the default Reports period (round 11 Y5).
 */
export function financialYearToDate(orgId: string, nowMs = Date.now()): ReportPeriod {
  const months = financialYearMonths(orgId, financialYearOf(orgId, nowMs));
  const to = saMonth(new Date(nowMs).toISOString())!;
  return makePeriod(months[0], to) as ReportPeriod;
}
