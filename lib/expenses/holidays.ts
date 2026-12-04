/**
 * South African public holidays, computed for any year from the Public
 * Holidays Act 36 of 1994 (schedule 1 and section 2(1): a holiday falling on
 * a Sunday is also observed on the following Monday). One-off holidays
 * proclaimed by the President (for example election days) are not included.
 */
function easterSunday(year: number): Date {
  // Anonymous Gregorian algorithm (Meeus/Jones/Butcher).
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);

const cache = new Map<number, Map<string, string>>();

/** Date (yyyy-mm-dd) → holiday name, for one year. */
export function saPublicHolidays(year: number): Map<string, string> {
  const cached = cache.get(year);
  if (cached) return cached;
  const fixed: Array<[number, number, string]> = [
    [1, 1, "New Year's Day"], [3, 21, "Human Rights Day"], [4, 27, "Freedom Day"], [5, 1, "Workers' Day"],
    [6, 16, "Youth Day"], [8, 9, "National Women's Day"], [9, 24, "Heritage Day"],
    [12, 16, "Day of Reconciliation"], [12, 25, "Christmas Day"], [12, 26, "Day of Goodwill"],
  ];
  const days = new Map<string, string>();
  for (const [month, day, name] of fixed) {
    const date = new Date(Date.UTC(year, month - 1, day));
    days.set(iso(date), name);
    if (date.getUTCDay() === 0) days.set(iso(addDays(date, 1)), `${name} (observed)`);
  }
  const easter = easterSunday(year);
  days.set(iso(addDays(easter, -2)), "Good Friday");
  days.set(iso(addDays(easter, 1)), "Family Day");
  cache.set(year, days);
  return days;
}

export function saHolidayName(date: string): string | undefined {
  const year = Number(date.slice(0, 4));
  return Number.isInteger(year) ? saPublicHolidays(year).get(date.slice(0, 10)) : undefined;
}
