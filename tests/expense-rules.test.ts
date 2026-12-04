/**
 * Expense audit rules (lib/expenses/rules): each rule is a pure function of
 * a receipt, its claim and its settings. No store, clock, network or model.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { Trip } from "../lib/db/schema";
import type { ExpenseReceipt, ExpenseRule, RuleContext } from "../lib/expenses/types";
import { randText } from "../lib/expenses/types";
import {
  bookingMismatch, dailyLimit, duplicate, EXPENSE_RULES, foreignCurrency, lateSubmission, missingReceipt,
  personalKeyword, taxInvoice, unmatched, weekendHoliday,
} from "../lib/expenses/rules";
import { saHolidayName, saPublicHolidays } from "../lib/expenses/holidays";
import { evaluateRules, suggestionFor } from "../lib/expenses/queue";

const trip = { id: "TRIP-1", orgId: "ORG-1", ownerId: "USR-1", startDate: "2026-09-08", endDate: "2026-09-09", bookings: [], travellerIds: ["USR-1"] } as unknown as Trip;

let serial = 0;
function receipt(fields: Partial<ExpenseReceipt> = {}): ExpenseReceipt {
  serial += 1;
  return {
    id: `RCPT-${serial}`, tripId: trip.id, vendor: "Sandton City lunch", amountZar: 400, vatZar: 52.17,
    date: "2026-09-08", category: "meals", status: "matched", currency: "ZAR",
    invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: "INV-1" }, ...fields,
  };
}

function ctx(subject: ExpenseReceipt, extra: Partial<RuleContext> = {}): RuleContext {
  return { trip, claimReceipts: [subject], sourceBookings: [], submittedAt: new Date("2026-09-15T08:00:00Z"), ...extra };
}

const run = (rule: ExpenseRule, subject: ExpenseReceipt, context = ctx(subject), params: Record<string, unknown> = {}) =>
  rule.evaluate(subject, context, { ...rule.defaults, ...params });

describe("rule catalogue", () => {
  it("has ten rules with unique ids, a title, description, severity, suggested action and a source", () => {
    assert.equal(EXPENSE_RULES.length, 10);
    assert.equal(new Set(EXPENSE_RULES.map((rule) => rule.id)).size, 10);
    for (const rule of EXPENSE_RULES) {
      assert.ok(rule.title && rule.description && rule.source, rule.id);
      assert.ok(["high", "medium", "low"].includes(rule.severity), rule.id);
      assert.ok(["approve", "reject", "request-info"].includes(rule.action), rule.id);
      assert.deepEqual(Object.keys(rule.defaults).sort(), Object.keys(rule.params).sort(), `${rule.id}: every parameter has a default`);
      assert.equal(run(rule, receipt()), null, `${rule.id}: an ordinary receipt passes`);
    }
    assert.ok(taxInvoice.needsFinanceConfirmation, "the tax-invoice rule lists what finance must confirm");
  });

  it("suggestion: reject beats request-info beats approve", () => {
    const hit = (action: "approve" | "reject" | "request-info") => ({ ruleId: "x", title: "x", severity: "low" as const, action, message: "" });
    assert.equal(suggestionFor([]), "approve");
    assert.equal(suggestionFor([hit("approve")]), "approve");
    assert.equal(suggestionFor([hit("approve"), hit("request-info")]), "request-info");
    assert.equal(suggestionFor([hit("request-info"), hit("reject")]), "reject");
  });

  it("evaluates only enabled rules and records which ran", () => {
    const subject = receipt({ vendor: "Spar groceries", currency: "USD" });
    const settings = Object.fromEntries(EXPENSE_RULES.map((rule) => [rule.id, { enabled: true, params: rule.defaults }]));
    assert.deepEqual(evaluateRules(subject, ctx(subject), settings).hits.map((hit) => hit.ruleId), ["personal-keyword", "foreign-currency"]);
    settings["personal-keyword"].enabled = false;
    const result = evaluateRules(subject, ctx(subject), settings);
    assert.deepEqual(result.hits.map((hit) => hit.ruleId), ["foreign-currency"]);
    assert.equal(result.evaluated.includes("personal-keyword"), false);
  });
});

describe("each rule", () => {
  it("missing-receipt: only lines marked without a receipt, above the threshold", () => {
    assert.match(run(missingReceipt, receipt({ receiptAttached: false }))!.message, /No receipt/);
    assert.equal(run(missingReceipt, receipt({ receiptAttached: true })), null);
    assert.equal(run(missingReceipt, receipt({ receiptAttached: undefined })), null, "absent means attached");
    assert.equal(run(missingReceipt, receipt({ receiptAttached: false, amountZar: 80 }), undefined, { minAmountZar: 100 }), null);
  });

  it("tax-invoice: VAT claimed needs supplier VAT number and invoice number; full invoice above the threshold", () => {
    assert.match(run(taxInvoice, receipt({ invoice: undefined }))!.message, /without a tax invoice/);
    assert.match(run(taxInvoice, receipt({ invoice: { kind: "none" } }))!.message, /without a tax invoice/);
    assert.match(run(taxInvoice, receipt({ invoice: { kind: "abridged", invoiceNumber: "1" } }))!.message, /supplier's VAT number/);
    assert.match(run(taxInvoice, receipt({ invoice: { kind: "abridged", supplierVatNumber: "1234567890", invoiceNumber: "1" } }))!.message, /valid supplier VAT number/);
    assert.match(run(taxInvoice, receipt({ invoice: { kind: "abridged", supplierVatNumber: "4123456789" } }))!.message, /invoice number/);
    const large = receipt({ amountZar: 6000, vatZar: 782.61 });
    assert.match(run(taxInvoice, large)!.message, /full tax invoice.*recipient's name/);
    assert.equal(run(taxInvoice, receipt({ amountZar: 6000, vatZar: 782.61, invoice: { kind: "full", supplierVatNumber: "4123456789", invoiceNumber: "9", recipientName: "Org" } })), null);
    assert.equal(run(taxInvoice, receipt({ amountZar: 50, vatZar: 6.52, invoice: undefined })), null, "R50 or less needs no tax invoice");
    assert.equal(run(taxInvoice, receipt({ vatZar: 0, invoice: undefined })), null, "no VAT claimed");
  });

  it("duplicate: same merchant, amount and day as an earlier line flags only the later one", () => {
    const first = receipt({ vendor: "Uber · hotel → meeting", amountZar: 84 });
    const second = receipt({ vendor: "Uber · office → airport", amountZar: 84 });
    const otherDay = receipt({ vendor: "Uber · home", amountZar: 84, date: "2026-09-09" });
    const claim = [first, second, otherDay];
    assert.equal(run(duplicate, first, ctx(first, { claimReceipts: claim })), null);
    assert.match(run(duplicate, second, ctx(second, { claimReceipts: claim }))!.message, /Uber · hotel → meeting/);
    assert.equal(run(duplicate, otherDay, ctx(otherDay, { claimReceipts: claim })), null);
    const differentAmount = receipt({ vendor: "Uber · x", amountZar: 85 });
    assert.equal(run(duplicate, differentAmount, ctx(differentAmount, { claimReceipts: [first, differentAmount] })), null);
  });

  it("weekend-holiday: Saturdays, Sundays and South African public holidays, each switchable", () => {
    assert.match(run(weekendHoliday, receipt({ date: "2026-09-12" }))!.message, /Saturday/);
    assert.match(run(weekendHoliday, receipt({ date: "2026-09-13" }))!.message, /Sunday/);
    assert.match(run(weekendHoliday, receipt({ date: "2026-09-24" }))!.message, /Heritage Day/);
    assert.equal(run(weekendHoliday, receipt({ date: "2026-09-12" }), undefined, { weekends: false }), null);
    assert.equal(run(weekendHoliday, receipt({ date: "2026-09-24" }), undefined, { publicHolidays: false }), null);
    assert.equal(run(weekendHoliday, receipt({ date: "2026-09-08" })), null);
  });

  it("holiday calendar: Easter-based days and the Sunday → Monday rule", () => {
    assert.equal(saHolidayName("2026-04-03"), "Good Friday");
    assert.equal(saHolidayName("2026-04-06"), "Family Day");
    assert.equal(saHolidayName("2027-03-26"), "Good Friday");
    // 16 August 2026 is not a holiday; 9 August 2026 (Women's Day) is a Sunday → Monday 10 August observed.
    assert.equal(saHolidayName("2026-08-09"), "National Women's Day");
    assert.equal(saHolidayName("2026-08-10"), "National Women's Day (observed)");
    assert.equal(saPublicHolidays(2026).size, 13);
  });

  it("daily-limit: meals per day add up; hotel per receipt", () => {
    const lunch = receipt({ amountZar: 900 });
    const dinner = receipt({ amountZar: 700 });
    const personal = receipt({ amountZar: 700, resolution: "personal" });
    assert.equal(run(dailyLimit, lunch, ctx(lunch, { claimReceipts: [lunch, dinner] }))!.message.includes(`${randText(1600)}, above the ${randText(1500)}`), true);
    assert.equal(run(dailyLimit, lunch, ctx(lunch, { claimReceipts: [lunch, personal] })), null, "personal spend does not count");
    assert.equal(run(dailyLimit, lunch, ctx(lunch, { claimReceipts: [lunch, dinner] }), { mealsPerDayZar: 2000 }), null);
    assert.match(run(dailyLimit, receipt({ category: "hotel", amountZar: 3600 }))!.message, /nightly standard/);
    assert.equal(run(dailyLimit, receipt({ category: "hotel", amountZar: 3500 })), null);
    assert.equal(run(dailyLimit, receipt({ category: "ground", amountZar: 9000 })), null);
  });

  it("personal-keyword: whole words only, from the configurable list", () => {
    assert.match(run(personalKeyword, receipt({ vendor: "Spar groceries (snacks)" }))!.message, /"groceries", "snacks"/);
    assert.equal(run(personalKeyword, receipt({ vendor: "Spar Sandton" })), null, "'Spar' is not 'spa'");
    assert.match(run(personalKeyword, receipt({ vendor: "Hotel", description: "Minibar" }))!.message, /minibar/);
    assert.equal(run(personalKeyword, receipt({ vendor: "Spar groceries" }), undefined, { keywords: ["wine"] }), null);
  });

  it("booking-mismatch: same supplier and kind as a booked leg, amount outside tolerance", () => {
    const sourceBookings = [{ kind: "flight", vendor: "FlySafair", amountZar: 12420, vatZar: 0, metadata: {} }] as RuleContext["sourceBookings"];
    const flight = receipt({ vendor: "FlySafair · FA213", category: "flight", amountZar: 1480 });
    assert.equal(run(bookingMismatch, flight, ctx(flight, { sourceBookings }))!.message.includes(randText(12420)), true);
    const close = receipt({ vendor: "FlySafair · FA213", category: "flight", amountZar: 12_900 });
    assert.equal(run(bookingMismatch, close, ctx(close, { sourceBookings })), null, "within 5%");
    assert.equal(run(bookingMismatch, flight), null, "no booking to compare with");
    const otherAirline = receipt({ vendor: "Airlink", category: "flight", amountZar: 1480 });
    assert.equal(run(bookingMismatch, otherAirline, ctx(otherAirline, { sourceBookings })), null);
  });

  it("late-submission: days after the trip ended against the deadline", () => {
    const subject = receipt();
    assert.equal(run(lateSubmission, subject), null);
    assert.match(run(lateSubmission, subject, ctx(subject, { submittedAt: new Date("2026-10-20T00:00:00Z") }))!.message, /41 days/);
    assert.equal(run(lateSubmission, subject, ctx(subject, { submittedAt: new Date("2026-10-20T00:00:00Z") }), { maxDaysAfterTrip: 60 }), null);
  });

  it("foreign-currency: anything but ZAR", () => {
    assert.match(run(foreignCurrency, receipt({ currency: "usd" }))!.message, /USD/);
    assert.equal(run(foreignCurrency, receipt({ currency: undefined })), null, "absent means ZAR");
  });

  it("unmatched: the matching result, even after the queue marked the receipt", () => {
    assert.ok(run(unmatched, receipt({ status: "flag" })));
    const queued = receipt({ status: "flag" });
    queued.review = { state: "pending", hits: [], suggestedAction: "approve", basis: "", rulesEvaluated: [], matchStatus: "matched", history: [] };
    assert.equal(run(unmatched, queued), null, "a receipt flagged only by other rules is not 'unmatched'");
  });
});
