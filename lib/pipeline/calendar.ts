/**
 * Which calendar business dates come from: the fixed demonstration calendar
 * or the real one. One decision, read from the environment only (no store),
 * so low-level modules can use it.
 *
 *   SAFIRI_CALENDAR=demo|real   explicit choice; anything else is a configuration error.
 *   otherwise                   real when SAFIRI_AI_MODE=live, or when
 *                               SAFIRI_AUTH_MODE=required (a pilot with real
 *                               sign-in, decision D1); demo otherwise, which
 *                               is what `npm run demo` and `npm run dev:demo` get.
 *
 * Live model mode always uses the real calendar, as before: an explicit
 * SAFIRI_CALENDAR=demo does not apply to it.
 *
 * The demo calendar is SAFIRI_DEMO_DATE (default 2026-09-15) at 09:00 UTC;
 * the business clock (./clock.ts) adds one second per audit entry to it.
 * The scripted assistant (SAFIRI_AI_MODE=demo) is independent of this: a
 * pilot keeps the scripted assistant and gets the real calendar.
 */
import { getAuthMode, getDemoNow, getRuntimeMode } from "../server/config";

export type BusinessCalendar = "demo" | "real";

export function businessCalendar(): BusinessCalendar {
  if (getRuntimeMode().mode !== "demo") return "real";
  const explicit = process.env.SAFIRI_CALENDAR?.trim();
  if (explicit === "demo" || explicit === "real") return explicit;
  if (explicit) throw new Error('SAFIRI_CALENDAR must be "demo" or "real".');
  return getAuthMode() === "required" ? "real" : "demo";
}

export const usesDemoCalendar = (): boolean => businessCalendar() === "demo";

/** Now on the business calendar, without the per-audit-entry step (see ./clock.ts for that). */
export function calendarNowMs(): number {
  return usesDemoCalendar() ? getDemoNow().getTime() : Date.now();
}

/** Today at 09:00 UTC on the business calendar: the anchor for fixture dates. */
export function calendarDayStartMs(): number {
  return Date.parse(`${new Date(calendarNowMs()).toISOString().slice(0, 10)}T09:00:00.000Z`);
}
