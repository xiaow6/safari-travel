/**
 * Travel policy rules (lib/policy/rules.ts) and the justification text check.
 * Pure functions: no store, no network.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  evaluateCart,
  evaluateItem,
  evaluateOption,
  evaluateTotal,
  TIER_CAP_ZAR,
  worstOutcome,
  type PolicyContext,
  type PolicyItem,
} from "../lib/policy/rules";
import { cleanJustification, exceptionIds, justificationRequired, MIN_JUSTIFICATION_CHARS } from "../lib/policy/justification";

const tier3: PolicyContext = { travellerTier: 3, budgetRemainingZar: 100_000 };
const flight = (over: Partial<PolicyItem> = {}): PolicyItem => ({ kind: "flight", vendor: "FlySafair", amountZar: 2_000, cabin: "eco", durationMinutes: 130, bbeeLevel: 1, ...over });
const hotel = (over: Partial<PolicyItem> = {}): PolicyItem => ({ kind: "hotel", vendor: "Hotel A", amountZar: 3_000, bbeeLevel: 2, withinHotelBand: true, ...over });
const rule = (results: ReturnType<typeof evaluateItem>, id: string) => results.find((r) => r.ruleId === id)!;

describe("policy rules", () => {
  it("trip total rules report how far over the tier cap and the budget a total is", () => {
    const within = evaluateTotal(TIER_CAP_ZAR[3], tier3);
    assert.deepEqual(within.map((r) => [r.ruleId, r.outcome, r.overByZar]), [["R01-budget", "within", null], ["R02-tier-cap", "within", null]]);
    const over = evaluateTotal(41_240, { travellerTier: 3, budgetRemainingZar: 40_000 });
    assert.deepEqual(over.map((r) => [r.ruleId, r.outcome, r.overByZar]), [["R01-budget", "over", 1_240], ["R02-tier-cap", "over", 6_240]]);
    assert.match(over[1].message, /Tier 3 trip cap/);
    const unknownBudget = evaluateTotal(1_000, { travellerTier: 1 });
    assert.equal(unknownBudget[0].outcome, "approval-required");
    assert.equal(evaluateTotal(10_000_000, { travellerTier: 5, budgetRemainingZar: Infinity })[1].outcome, "within", "Tier 5 has no cap");
  });

  it("cabin class depends on tier and the longest sector", () => {
    const cls = (item: PolicyItem, tier: number) => rule(evaluateItem(item, { travellerTier: tier, budgetRemainingZar: 1e9 }), "R03-class");
    assert.equal(cls(flight(), 1).outcome, "within");
    assert.equal(cls(flight({ cabin: "premium-eco", durationMinutes: 120 }), 2).outcome, "within");
    assert.equal(cls(flight({ cabin: "premium-eco", durationMinutes: 119 }), 2).outcome, "approval-required");
    assert.equal(cls(flight({ cabin: "premium-eco", durationMinutes: 300 }), 1).outcome, "approval-required");
    assert.equal(cls(flight({ cabin: "biz", durationMinutes: 240 }), 3).outcome, "within");
    assert.equal(cls(flight({ cabin: "biz", durationMinutes: 239 }), 3).outcome, "approval-required");
    assert.equal(cls(flight({ cabin: "biz", durationMinutes: 600 }), 2).overByZar, null, "approval rules carry no amount");
  });

  it("B-BBEE preference is a rule of its own: Level 1–2 preferred, unrated neutral", () => {
    const bee = (level?: number) => rule(evaluateItem(flight({ bbeeLevel: level }), tier3), "R04-bee");
    assert.equal(bee(1).outcome, "within");
    assert.equal(bee(2).outcome, "within");
    assert.equal(bee(3).outcome, "approval-required");
    assert.match(bee(4).message, /Level 4/);
    assert.equal(bee(undefined).outcome, "within");
    assert.equal(rule(evaluateItem(hotel({ bbeeLevel: 5 }), tier3), "R04-bee").outcome, "approval-required");
  });

  it("hotels outside the hotel band need approval; ground legs only count towards the total", () => {
    assert.equal(rule(evaluateItem(hotel({ withinHotelBand: false }), tier3), "R06-hotel-band").outcome, "approval-required");
    assert.equal(rule(evaluateItem(hotel({ withinHotelBand: undefined }), tier3), "R06-hotel-band").outcome, "within");
    assert.deepEqual(evaluateItem({ kind: "ground", vendor: "Bolt", amountZar: 500 }, tier3), []);
    assert.equal(evaluateCart([{ kind: "ground", vendor: "Bolt", amountZar: 40_000 }], tier3).outcome, "over");
  });

  it("the worst result decides: over > approval-required > within", () => {
    assert.equal(worstOutcome([]), "within");
    assert.equal(worstOutcome(["within", "approval-required"]), "approval-required");
    assert.equal(worstOutcome(["approval-required", "over", "within"]), "over");
  });

  it("a search option's result matches the cart it would produce", () => {
    const others = [flight({ amountZar: 9_000 }), { kind: "ground", vendor: "Bolt", amountZar: 600 }];
    const ctx = { travellerTier: 2, budgetRemainingZar: 20_000 };
    for (const option of [hotel({ amountZar: 4_000 }), hotel({ amountZar: 9_000, bbeeLevel: 4 }), hotel({ amountZar: 12_000, withinHotelBand: false })]) {
      const shown = evaluateOption(option, others, ctx);
      const submitted = evaluateCart([...others, option], ctx);
      assert.equal(shown.projectedTotalZar, 9_000 + 600 + option.amountZar);
      assert.equal(shown.outcome, submitted.outcome, `${option.amountZar}: option and cart agree`);
      const strip = (rs: typeof shown.results) => rs.map(({ itemIndex: _i, ...r }) => r);
      assert.deepEqual(strip(shown.results), strip(submitted.results.filter((r) => r.itemIndex === undefined || r.itemIndex === others.length)));
    }
  });
});

describe("policy justification text", () => {
  it("needs at least 10 characters after trimming, counted as characters", () => {
    assert.equal(MIN_JUSTIFICATION_CHARS, 10);
    assert.equal(cleanJustification(undefined), undefined);
    assert.equal(cleanJustification(42), undefined);
    assert.equal(cleanJustification("   too short   "), undefined);
    assert.equal(cleanJustification("          "), undefined);
    assert.equal(cleanJustification(" 123456789 "), undefined);
    assert.equal(cleanJustification("  Client visit  "), "Client visit");
    assert.equal(cleanJustification("客户临时要求现场会议改期"), "客户临时要求现场会议改期");
    assert.equal(cleanJustification("客户要求现场会议"), undefined, "8 characters, even though more than 10 bytes");
    assert.equal(cleanJustification("x".repeat(5_000))!.length, 2_000);
  });

  it("is required only when the cart is not within policy", () => {
    const within = evaluateCart([flight()], tier3);
    const over = evaluateCart([flight({ amountZar: 50_000, bbeeLevel: 4 })], tier3);
    assert.equal(justificationRequired(within), false);
    assert.equal(justificationRequired(over), true);
    assert.deepEqual(exceptionIds(over), ["R02-tier-cap", "R04-bee"]);
    assert.equal(justificationRequired(undefined), false);
  });
});
