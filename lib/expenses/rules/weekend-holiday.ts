import type { ExpenseRule } from "../types";
import { dayText } from "../types";
import { saHolidayName } from "../holidays";

/** Spend on a Saturday, Sunday or South African public holiday. */
export const weekendHoliday: ExpenseRule = {
  id: "weekend-holiday",
  title: "Weekend or public holiday",
  description: "The expense date is a weekend or a South African public holiday.",
  severity: "low",
  action: "approve",
  defaultEnabled: true,
  params: { weekends: { type: "boolean" }, publicHolidays: { type: "boolean" } },
  defaults: { weekends: true, publicHolidays: true },
  source: "Public Holidays Act 36 of 1994 (schedule 1; s2(1) Sunday → Monday). One-off proclaimed holidays are not included.",
  evaluate(receipt, _ctx, params) {
    const date = receipt.date.slice(0, 10);
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (params.weekends && (day === 0 || day === 6)) return { message: `${dayText(date)} is a ${day === 0 ? "Sunday" : "Saturday"}; check it was business travel.` };
    const holiday = params.publicHolidays ? saHolidayName(date) : undefined;
    if (holiday) return { message: `${dayText(date)} is a public holiday (${holiday}); check it was business travel.` };
    return null;
  },
};
