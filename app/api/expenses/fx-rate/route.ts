/**
 * GET /api/expenses/fx-rate?currency=USD&date=YYYY-MM-DD[&amount=123.45][&tripId=…]
 * The reference rate a foreign-currency receipt of that date would use, to
 * prefill the rand amount (the person may still change it). Answers
 * { currency, date, rate: { zarPerUnit, rateDate, ageDays } | null,
 *   amountZar (amount × rate, when amount is given and a rate exists) | null,
 *   lookbackDays, source }.
 * Any signed-in person, for their own organisation (in the demonstration,
 * the organisation of tripId, else the first one). Read-only.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { canViewTrip, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { CURRENCIES, validDate } from "@/lib/expenses/entry";
import { LOOKBACK_DAYS, referenceRate } from "@/lib/expenses/fx-rates";

export const runtime = "nodejs";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const params = new URL(req.url).searchParams;
  const extra = [...params.keys()].find((key) => !["currency", "date", "amount", "tripId"].includes(key));
  if (extra) return json({ error: `Unknown query parameter: ${extra}.`, field: extra }, 400);
  const currency = params.get("currency") ?? "";
  if (!(CURRENCIES as readonly string[]).includes(currency) || currency === "ZAR") {
    return json({ error: `currency must be one of ${CURRENCIES.filter((code) => code !== "ZAR").join(", ")}.`, field: "currency" }, 400);
  }
  const date = params.get("date") ?? "";
  if (!validDate(date)) return json({ error: "date must be a calendar date as YYYY-MM-DD.", field: "date" }, 400);
  const amountRaw = params.get("amount");
  const amount = amountRaw === null ? null : Number(amountRaw);
  if (amount !== null && (!/^\d{1,7}(\.\d{1,2})?$/.test(amountRaw!) || !(amount > 0))) return json({ error: "amount must be a number above 0 with at most two decimals.", field: "amount" }, 400);
  const tripId = params.get("tripId");
  let orgId: string | undefined;
  if (ctx.required) orgId = ctx.user.orgId;
  else {
    const trip = tripId ? db.state.trips.find((candidate) => candidate.id === tripId) : undefined;
    orgId = trip?.orgId ?? db.state.organizations[0]?.id;
  }
  if (ctx.required && tripId) {
    const trip = db.state.trips.find((candidate) => candidate.id === tripId);
    if (!trip || !canViewTrip(ctx.user, trip)) return json({ error: "trip not found" }, 404);
  }
  const rate = orgId ? referenceRate(orgId, currency, date) : null;
  return json({
    currency, date,
    rate: rate ? { zarPerUnit: rate.rate, rateDate: rate.rateDate, ageDays: rate.ageDays } : null,
    amountZar: rate && amount !== null ? Math.round(amount * rate.rate * 100) / 100 : null,
    lookbackDays: LOOKBACK_DAYS,
    source: "Reference rates entered by your administrator. Safiri does not fetch exchange rates.",
  });
}
