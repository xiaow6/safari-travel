/**
 * Travel policy rules as pure functions.
 *
 * One rule set serves three callers, so what a search option shows is what
 * submission decides:
 *   - each flight / hotel option returned by search (evaluateOption),
 *   - the whole cart at submission and in the evaluate_policy tool (evaluateCart),
 *   - the justification check (lib/policy/justification.ts).
 *
 * Item rules look at one flight or hotel; trip rules look at the cart total.
 * An option is judged on the cart it would produce: the trip's other legs
 * plus this option.
 *
 * Outcomes: "within" (符合), "over" (超出: a money limit is exceeded, with the
 * amount), "approval-required" (需审批: allowed only with approval, no amount).
 */
import type { HotelCapPolicy } from "../db/schema";
import { stayCap } from "./hotel-caps";
import { resolveCity } from "../agents/inventory-gen";

export type PolicyOutcome = "within" | "over" | "approval-required";

export type PolicyRuleId = "R01-budget" | "R02-tier-cap" | "R03-class" | "R04-bee" | "R06-hotel-band";

export interface PolicyRuleResult {
  ruleId: PolicyRuleId;
  outcome: PolicyOutcome;
  /** ZAR above the limit when outcome is "over"; otherwise null. */
  overByZar: number | null;
  /** Readable explanation for travellers and approvers. */
  message: string;
  /** Cart position the result is about (item rules only). */
  itemIndex?: number;
}

export interface PolicyEvaluation {
  /** Worst outcome across results. */
  outcome: PolicyOutcome;
  results: PolicyRuleResult[];
}

/** A flight or hotel as the rules see it. Other kinds count towards totals only. */
export interface PolicyItem {
  kind: string;
  vendor: string;
  amountZar: number;
  /** Flights: cabin class. */
  cabin?: string;
  /** Flights: longest sector, minutes. */
  durationMinutes?: number;
  /** Flights: where the leg starts and ends (airport or city codes), for wording only. */
  from?: string;
  to?: string;
  /** Supplier B-BBEE level, when rated. */
  bbeeLevel?: number;
  /** Hotels: inside the configured hotel band. Unknown counts as inside. Used when no cap applies. */
  withinHotelBand?: boolean;
  /** Hotels: the stay, for the organisation's city/season nightly caps. */
  city?: string;
  checkIn?: string;
  nights?: number;
  rooms?: number;
}

export interface PolicyContext {
  travellerTier: number;
  /** Cost-centre budget still available; undefined when the cost centre is unknown. */
  budgetRemainingZar?: number;
  /** Nightly hotel caps by city and season; none when the organisation has not set any. */
  hotelCaps?: HotelCapPolicy | null;
}

/** Trip total limits by employee tier (moved from the evaluate_policy tool). */
export const TIER_CAP_ZAR: Readonly<Record<number, number>> = { 1: 12_000, 2: 18_000, 3: 35_000, 4: 100_000, 5: Infinity };

/** B-BBEE levels treated as preferred suppliers. */
export const PREFERRED_BBEE_MAX_LEVEL = 2;

const rank: Record<PolicyOutcome, number> = { within: 0, "approval-required": 1, over: 2 };
const zar = (n: number) => `R ${Math.round(n).toLocaleString("en-ZA")}`;
const cityName = (code: string) => resolveCity(code)?.name ?? code;
const flightLength = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m}-minute`;
};

/** What each rule checks, in words people read (D5): show these, not the rule ids. */
export const RULE_LABELS: Readonly<Record<PolicyRuleId, { en: string; zh: string }>> = {
  "R01-budget": { en: "Cost-centre budget", zh: "成本中心预算" },
  "R02-tier-cap": { en: "Trip limit for the traveller's grade", zh: "员工等级行程上限" },
  "R03-class": { en: "Cabin class", zh: "舱位等级" },
  "R04-bee": { en: "Preferred suppliers (B-BBEE)", zh: "优先供应商（B-BBEE）" },
  "R06-hotel-band": { en: "Hotel rate", zh: "酒店价格" },
};

export function worstOutcome(outcomes: Iterable<PolicyOutcome>): PolicyOutcome {
  let worst: PolicyOutcome = "within";
  for (const o of outcomes) if (rank[o] > rank[worst]) worst = o;
  return worst;
}

function cabinAllowed(cabin: string, tier: number, sectorMinutes: number): boolean {
  return cabin === "eco" ||
    (cabin === "premium-eco" && tier >= 2 && sectorMinutes >= 120) ||
    (cabin === "biz" && tier >= 3 && sectorMinutes >= 240);
}

/** Rules that judge one flight or hotel. */
export function evaluateItem(item: PolicyItem, ctx: PolicyContext, itemIndex?: number): PolicyRuleResult[] {
  const at = itemIndex === undefined ? {} : { itemIndex };
  const results: PolicyRuleResult[] = [];
  if (item.kind === "flight") {
    const cabin = item.cabin ?? "eco";
    const sector = item.durationMinutes ?? 0;
    // City names, never airport codes (D5): "Johannesburg to Cape Town".
    const route = item.from && item.to ? `${cityName(item.from)} to ${cityName(item.to)}` : undefined;
    results.push(cabinAllowed(cabin, ctx.travellerTier, sector)
      ? { ruleId: "R03-class", outcome: "within", overByZar: null, message: `${cabinName(cabin)} is allowed for Tier ${ctx.travellerTier} on ${route ? `the ${route} flight` : "this flight"}.`, ...at }
      : { ruleId: "R03-class", outcome: "approval-required", overByZar: null, message: `${cabinName(cabin)} needs approval for Tier ${ctx.travellerTier} on a ${flightLength(sector)} flight${route ? ` from ${route}` : ""}.`, ...at });
  }
  if (item.kind === "flight" || item.kind === "hotel") {
    const level = item.bbeeLevel;
    results.push(level === undefined
      ? { ruleId: "R04-bee", outcome: "within", overByZar: null, message: `${item.vendor} has no B-BBEE rating on file; no preference applied.`, ...at }
      : level <= PREFERRED_BBEE_MAX_LEVEL
        ? { ruleId: "R04-bee", outcome: "within", overByZar: null, message: `${item.vendor} is a preferred B-BBEE Level ${level} supplier.`, ...at }
        : { ruleId: "R04-bee", outcome: "approval-required", overByZar: null, message: `${item.vendor} is B-BBEE Level ${level}; Level 1–${PREFERRED_BBEE_MAX_LEVEL} suppliers are preferred.`, ...at });
  }
  const cap = item.kind === "hotel" && item.city && item.checkIn && item.nights
    ? stayCap(ctx.hotelCaps, { city: item.city, checkIn: item.checkIn, nights: item.nights, rooms: item.rooms ?? 1 })
    : undefined;
  if (cap) {
    const nightly = [...new Set(cap.nights.map((n) => n.capZar))].sort((a, b) => a - b);
    const rates = nightly.length === 1 ? `${zar(nightly[0])} a night` : `${zar(nightly[0])} to ${zar(nightly.at(-1)!)} a night, by season`;
    // "2 nights", or "2 nights in 5 rooms" for a group (D5: no "room-nights").
    const nights = cap.nights.length;
    const stay = `${nights} ${nights === 1 ? "night" : "nights"}${cap.rooms > 1 ? ` in ${cap.rooms} rooms` : ""}`;
    const place = cityName(cap.city);
    results.push(item.amountZar > cap.allowedZar
      ? { ruleId: "R06-hotel-band", outcome: "over", overByZar: item.amountZar - cap.allowedZar, message: `${item.vendor}: ${zar(item.amountZar)} for ${stay} is over the ${place} hotel limit of ${zar(cap.allowedZar)} (${rates}).`, ...at }
      : { ruleId: "R06-hotel-band", outcome: "within", overByZar: null, message: `${item.vendor} is within the ${place} hotel limit of ${zar(cap.allowedZar)} for ${stay} (${rates}).`, ...at });
  } else if (item.kind === "hotel") {
    results.push(item.withinHotelBand === false
      ? { ruleId: "R06-hotel-band", outcome: "approval-required", overByZar: null, message: `${item.vendor} is above the hotel band for this traveller.`, ...at }
      : { ruleId: "R06-hotel-band", outcome: "within", overByZar: null, message: `${item.vendor} is within the hotel band.`, ...at });
  }
  return results;
}

/** Rules that judge the cart total. */
export function evaluateTotal(totalZar: number, ctx: PolicyContext): PolicyRuleResult[] {
  const cap = TIER_CAP_ZAR[ctx.travellerTier] ?? 0;
  const results: PolicyRuleResult[] = [];
  if (ctx.budgetRemainingZar === undefined) {
    results.push({ ruleId: "R01-budget", outcome: "approval-required", overByZar: null, message: "The cost centre is unknown, so its budget cannot be checked." });
  } else if (totalZar > ctx.budgetRemainingZar) {
    results.push({ ruleId: "R01-budget", outcome: "over", overByZar: totalZar - ctx.budgetRemainingZar, message: `${zar(totalZar)} exceeds the cost centre's remaining budget of ${zar(ctx.budgetRemainingZar)}.` });
  } else {
    results.push({ ruleId: "R01-budget", outcome: "within", overByZar: null, message: "Within the cost centre's remaining budget." });
  }
  results.push(totalZar > cap
    ? { ruleId: "R02-tier-cap", outcome: "over", overByZar: totalZar - cap, message: `${zar(totalZar)} is over the Tier ${ctx.travellerTier} trip cap of ${zar(cap)}.` }
    : { ruleId: "R02-tier-cap", outcome: "within", overByZar: null, message: cap === Infinity ? `Tier ${ctx.travellerTier} has no trip cap.` : `Within the Tier ${ctx.travellerTier} trip cap of ${zar(cap)}.` });
  return results;
}

/** The whole cart: trip rules on the total, then item rules for each item. */
export function evaluateCart(items: readonly PolicyItem[], ctx: PolicyContext, totalZar = sumAmounts(items)): PolicyEvaluation {
  const results = [...evaluateTotal(totalZar, ctx), ...items.flatMap((item, index) => evaluateItem(item, ctx, index))];
  return { outcome: worstOutcome(results.map((r) => r.outcome)), results };
}

/**
 * One search option, judged on the cart it would produce (`otherItems` plus
 * this option): its own item rules and the trip rules on the projected total.
 */
export function evaluateOption(option: PolicyItem, otherItems: readonly PolicyItem[], ctx: PolicyContext): PolicyEvaluation & { projectedTotalZar: number } {
  const projectedTotalZar = sumAmounts(otherItems) + option.amountZar;
  const results = [...evaluateTotal(projectedTotalZar, ctx), ...evaluateItem(option, ctx)];
  return { outcome: worstOutcome(results.map((r) => r.outcome)), results, projectedTotalZar };
}

function sumAmounts(items: readonly PolicyItem[]): number {
  return items.reduce((sum, item) => sum + (Number.isFinite(item.amountZar) ? item.amountZar : 0), 0);
}

function cabinName(cabin: string): string {
  return cabin === "biz" ? "Business class" : cabin === "premium-eco" ? "Premium economy" : "Economy";
}
