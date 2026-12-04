/**
 * Working time in South Africa: weekdays between a start and end hour, South
 * African Standard Time (UTC+2, no daylight saving), skipping public holidays.
 *
 * PUBLIC HOLIDAYS — MAINTAINED LIST, NEEDS YEARLY UPKEEP.
 * Source: Public Holidays Act 36 of 1994 (the schedule of fixed days, and
 * section 2(1): a public holiday that falls on a Sunday is observed on the
 * following Monday), with Good Friday and Family Day from the date of Easter.
 * The list covers 2026 and 2027. Before 2028 starts, add that year (and any
 * one-off day the President proclaims, such as an election day, as soon as
 * it is gazetted: none is listed here). For a year that is not listed the
 * calendar falls back to the same Act's rules computed in
 * lib/expenses/holidays.ts, and `holidayListCovers(year)` says so.
 */
import { saPublicHolidays } from "../expenses/holidays";

/** date (YYYY-MM-DD) → name. Observed Mondays are listed as their own entries. */
export const SA_PUBLIC_HOLIDAYS: Readonly<Record<string, string>> = {
  // 2026 (Easter Sunday 5 April)
  "2026-01-01": "New Year's Day",
  "2026-03-21": "Human Rights Day", // Saturday: no Monday off (the Act moves only Sundays)
  "2026-04-03": "Good Friday",
  "2026-04-06": "Family Day",
  "2026-04-27": "Freedom Day",
  "2026-05-01": "Workers' Day",
  "2026-06-16": "Youth Day",
  "2026-08-09": "National Women's Day", // Sunday
  "2026-08-10": "National Women's Day (observed)",
  "2026-09-24": "Heritage Day",
  "2026-12-16": "Day of Reconciliation",
  "2026-12-25": "Christmas Day",
  "2026-12-26": "Day of Goodwill", // Saturday
  // 2027 (Easter Sunday 28 March)
  "2027-01-01": "New Year's Day",
  "2027-03-21": "Human Rights Day", // Sunday
  "2027-03-22": "Human Rights Day (observed)",
  "2027-03-26": "Good Friday",
  "2027-03-29": "Family Day",
  "2027-04-27": "Freedom Day",
  "2027-05-01": "Workers' Day", // Saturday
  "2027-06-16": "Youth Day",
  "2027-08-09": "National Women's Day",
  "2027-09-24": "Heritage Day",
  "2027-12-16": "Day of Reconciliation",
  "2027-12-25": "Christmas Day", // Saturday
  "2027-12-26": "Day of Goodwill", // Sunday
  "2027-12-27": "Day of Goodwill (observed)",
};

export const HOLIDAY_LIST_YEARS: readonly number[] = [2026, 2027];
export const holidayListCovers = (year: number) => HOLIDAY_LIST_YEARS.includes(year);

export const CALENDAR_NOTE =
  "Working time skips weekends and South African public holidays (Public Holidays Act 36 of 1994, Sunday holidays observed on Monday). " +
  `The holiday list is maintained in code for ${HOLIDAY_LIST_YEARS.join(" and ")} and needs yearly upkeep; one-off proclaimed days are not included.`;

const SAST_OFFSET_MS = 2 * 3_600_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function holidayName(date: string): string | undefined {
  const year = Number(date.slice(0, 4));
  if (holidayListCovers(year)) return SA_PUBLIC_HOLIDAYS[date];
  return saPublicHolidays(year).get(date);
}

/** Weekday that is not a public holiday (date as YYYY-MM-DD, South African calendar). */
export function isWorkingDay(date: string): boolean {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidayName(date);
}

export interface WorkingDay { startHour: number; endHour: number }

/** South African calendar date of an instant. */
const sastDate = (ms: number) => new Date(ms + SAST_OFFSET_MS).toISOString().slice(0, 10);
/** UTC instant of an hour on a South African date. */
const sastInstant = (date: string, hour: number) => Date.parse(`${date}T00:00:00Z`) + hour * HOUR_MS - SAST_OFFSET_MS;
const nextDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

function checkDay(day: WorkingDay) {
  if (!(day.startHour >= 0 && day.endHour <= 24 && day.endHour > day.startHour)) throw new Error("Working day must start before it ends, within 0–24.");
}

/** The instant `hours` working hours after `from`. */
export function addWorkingHours(from: Date, hours: number, day: WorkingDay): Date {
  checkDay(day);
  let remaining = hours * HOUR_MS;
  let date = sastDate(from.getTime());
  let cursor = from.getTime();
  for (let guard = 0; guard < 3660; guard += 1, date = nextDate(date)) {
    if (!isWorkingDay(date)) continue;
    const open = Math.max(cursor, sastInstant(date, day.startHour));
    const close = sastInstant(date, day.endHour);
    if (open >= close) continue;
    if (close - open >= remaining) return new Date(open + remaining);
    remaining -= close - open;
    cursor = close;
  }
  throw new Error("Working-time calculation ran past ten years.");
}

/** Working hours between two instants (0 when `to` is not after `from`), to two decimals. */
export function workingHoursBetween(from: Date, to: Date, day: WorkingDay): number {
  checkDay(day);
  const end = to.getTime();
  let total = 0;
  let date = sastDate(from.getTime());
  for (let guard = 0; guard < 3660 && sastInstant(date, 0) < end; guard += 1, date = nextDate(date)) {
    if (!isWorkingDay(date)) continue;
    const open = Math.max(from.getTime(), sastInstant(date, day.startHour));
    const close = Math.min(end, sastInstant(date, day.endHour));
    if (close > open) total += close - open;
  }
  return Math.round((total / HOUR_MS) * 100) / 100;
}

/** Default working day where an organisation has not set one. */
export const DEFAULT_WORKING_DAY: WorkingDay = { startHour: 8, endHour: 17 };
