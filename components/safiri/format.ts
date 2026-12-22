/**
 * One way to write dates and amounts on every page (round 9, U16 / D5):
 * "3 Nov 2026", "3–5 Nov 2026", "28 Nov – 2 Dec 2026", "R 2 710", "R 262.40".
 * Dates are calendar days (YYYY-MM-DD, or the date part of an ISO time) and are
 * read as such, never shifted by the browser's time zone.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parts(value?: string | null): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** "3 Nov 2026"; "" when there is no date. */
export function fmtDay(value?: string | null, { weekday = false, year = true } = {}): string {
  const p = parts(value);
  if (!p) return "";
  const wd = weekday ? `${WEEKDAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]} ` : "";
  return `${wd}${p.d} ${MONTHS[p.m - 1]}${year ? ` ${p.y}` : ""}`;
}

/** "3–5 Nov 2026", "28 Nov – 2 Dec 2026", "30 Dec 2026 – 2 Jan 2027", one day "3 Nov 2026". */
export function fmtDayRange(start?: string | null, end?: string | null): string {
  const a = parts(start);
  const b = parts(end) ?? a;
  if (!a || !b) return fmtDay(start) || fmtDay(end);
  if (a.y === b.y && a.m === b.m && a.d === b.d) return fmtDay(start);
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${MONTHS[a.m - 1]} ${a.y}`;
  if (a.y === b.y) return `${a.d} ${MONTHS[a.m - 1]} – ${b.d} ${MONTHS[b.m - 1]} ${a.y}`;
  return `${fmtDay(start)} – ${fmtDay(end)}`;
}

/** Date part of an instant in South African time, as YYYY-MM-DD. */
export function saDay(ms: number): string {
  return new Date(ms + 2 * 3_600_000).toISOString().slice(0, 10);
}

/** "R 2 710" (whole rand) or "R 262.40" (cents when there are any). Grouping with a narrow space, as in en-ZA. */
export function fmtZar(amount: number | null | undefined, { cents = "auto" as "auto" | "always" | "never" } = {}): string {
  if (amount == null || !Number.isFinite(amount)) return "";
  const abs = Math.abs(amount);
  const showCents = cents === "always" || (cents === "auto" && Math.round(abs * 100) % 100 !== 0);
  const fixed = showCents ? abs.toFixed(2) : String(Math.round(abs));
  const [whole, frac] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return `${amount < 0 && Number(fixed) !== 0 ? "−" : ""}R\u00A0${grouped}${frac ? `.${frac}` : ""}`;
}

/** "+R 121" / "−R 121" / "same price". */
export function fmtZarDelta(delta: number): string {
  if (Math.round(delta) === 0) return "same price";
  return `${delta > 0 ? "+" : "−"}${fmtZar(Math.abs(delta))}`;
}

/** Working hours as people say it: "3 working hours", then "4 working days" once past two working days (08:00–17:00 by default). */
export function fmtWaiting(workingHours: number | null | undefined, hoursPerDay = 9): string {
  if (workingHours == null || !Number.isFinite(workingHours)) return "";
  if (workingHours < 1) return "under an hour";
  if (workingHours < hoursPerDay * 2) { const h = Math.round(workingHours); return `${h} working hour${h === 1 ? "" : "s"}`; }
  const days = Math.round(workingHours / hoursPerDay);
  return `${days} working days`;
}
