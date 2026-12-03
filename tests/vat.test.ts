/**
 * VAT rule table unit tests (lib/tax/vat.ts). Pure functions; no store or network.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  VAT_RULES,
  ZA_VAT_STANDARD_RATE,
  classifyBookingLeg,
  sumZar,
  vatForBookingLeg,
  vatForReceipt,
  vatIncluded,
} from "../lib/tax/vat";

describe("VAT rule table", () => {
  it("uses the 15% South African standard rate and extracts VAT from inclusive prices", () => {
    assert.equal(ZA_VAT_STANDARD_RATE, 0.15);
    assert.equal(vatIncluded(115, 0.15), 15, "R 115 incl. VAT contains R 15 VAT (15/115)");
    assert.equal(vatIncluded(920, 0.15), 120);
    assert.equal(vatIncluded(1480, 0.15), 193.04, "rounded to cents");
    assert.equal(vatIncluded(1000, 0), 0);
    assert.equal(vatIncluded(-5, 0.15), 0);
  });

  it("documents every rule with a legal basis and a confirmation status", () => {
    for (const [key, rule] of Object.entries(VAT_RULES)) {
      assert.equal(rule.category, key);
      assert.ok(rule.legalBasis.length > 10, `${key} names its source`);
      assert.ok(["confirmed", "pending-finance"].includes(rule.status));
      assert.ok(rule.rate === 0 || rule.rate === ZA_VAT_STANDARD_RATE, `${key} uses 0% or the standard rate`);
      assert.equal(rule.rate > 0, rule.treatment === "standard", `${key}: only standard-rated supplies carry VAT`);
    }
    assert.equal(VAT_RULES["ground-passenger-domestic"].status, "pending-finance", "road passenger transport awaits finance");
    assert.equal(VAT_RULES["visa-fee"].status, "pending-finance");
  });

  it("zero-rates international flights and standard-rates domestic flights", () => {
    const domestic = { kind: "flight", amountZar: 2580, metadata: { from: "JNB", to: "CPT" } };
    assert.deepEqual(vatForBookingLeg(domestic), { category: "air-domestic", rate: 0.15, vatZar: 336.52, status: "confirmed" });
    const international = { kind: "flight", amountZar: 29880, metadata: { from: "JNB", to: "LOS" } };
    assert.deepEqual(vatForBookingLeg(international), { category: "air-international", rate: 0, vatZar: 0, status: "confirmed" });
    const roundTrip = { kind: "flight", amountZar: 78400, metadata: { from: "JNB", to: "LHR", segments: [{ from: "JNB", to: "LHR" }, { from: "LHR", to: "JNB" }] } };
    assert.equal(classifyBookingLeg(roundTrip), "air-international");
    assert.equal(classifyBookingLeg({ kind: "flight", amountZar: 1, metadata: {} }, { origin: "Johannesburg", destination: "Durban" }), "air-domestic",
      "falls back to the trip route when a leg has no airports");
    assert.equal(classifyBookingLeg({ kind: "flight", amountZar: 1, metadata: { from: "XXX", to: "JNB" } }), "unclassified");
  });

  it("standard-rates domestic hotels and leaves foreign stays and fees without SA VAT", () => {
    assert.deepEqual(vatForBookingLeg({ kind: "hotel", amountZar: 16080, metadata: { city: "CPT" } }),
      { category: "accommodation-domestic", rate: 0.15, vatZar: 2097.39, status: "confirmed" });
    assert.equal(vatForBookingLeg({ kind: "hotel", amountZar: 8420, metadata: {} }, { destination: "Lagos" }).vatZar, 0);
    assert.equal(classifyBookingLeg({ kind: "hotel", amountZar: 1, metadata: {} }, { destination: "London" }), "accommodation-foreign");
    assert.equal(vatForBookingLeg({ kind: "visa", amountZar: 1200, metadata: {} }).vatZar, 0);
  });

  it("treats local passenger transport as exempt (pending finance) but car hire as standard-rated", () => {
    const bolt = vatForBookingLeg({ kind: "ground", vendor: "Bolt Corporate", amountZar: 1360, metadata: {} }, { destination: "Cape Town" });
    assert.deepEqual(bolt, { category: "ground-passenger-domestic", rate: 0, vatZar: 0, status: "pending-finance" });
    assert.equal(classifyBookingLeg({ kind: "ground", vendor: "Avis", amountZar: 1, metadata: {} }, { destination: "Durban" }), "ground-car-hire-domestic");
    assert.equal(classifyBookingLeg({ kind: "ground", vendor: "Heathrow Express", amountZar: 1, metadata: {} }, { destination: "London" }), "ground-foreign");
  });

  it("classifies receipts by category and place", () => {
    assert.equal(vatForReceipt("flight", 1480, { domestic: true }).vatZar, 193.04);
    assert.equal(vatForReceipt("hotel", 2900, { domestic: true }).vatZar, 378.26);
    assert.equal(vatForReceipt("meals", 1290, { domestic: true }).vatZar, 168.26);
    assert.equal(vatForReceipt("ground", 412, { domestic: true, vendor: "Uber · airport → office" }).vatZar, 0);
    assert.equal(vatForReceipt("other", 60, { domestic: true }).vatZar, 7.83);
    assert.equal(vatForReceipt("meals", 500, { domestic: false }).category, "foreign-expense");
    assert.equal(vatForReceipt("flight", 500, { domestic: false }).vatZar, 0);
  });

  it("sums money in cents", () => {
    assert.equal(sumZar([0.1, 0.2]), 0.3);
    assert.equal(sumZar([2097.39, 1620, 0]), 3717.39);
  });
});
