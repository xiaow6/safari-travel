/**
 * Round 11 Y4: the receipt reader seam. The local stand-in reads nothing;
 * a reader's values are checked and only confident ones prefill the form;
 * reading saves nothing; a submitted entry records which fields were read,
 * corrected or typed. No network, no credentials.
 */
process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";

import { strict as assert } from "node:assert";
import { after, afterEach, before, describe, it } from "node:test";
import type { ReceiptReader, ReceiptReadInput } from "../lib/providers/types";

let providers: typeof import("../lib/providers");
let reading: typeof import("../lib/providers/receipt-reading");
let demoReader: typeof import("../lib/providers/demo/receipt-reader");
const originalFetch = globalThis.fetch;
let networkCalls = 0;

before(async () => {
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("no network"); };
  providers = await import("../lib/providers");
  reading = await import("../lib/providers/receipt-reading");
  demoReader = await import("../lib/providers/demo/receipt-reader");
});
afterEach(() => { providers.setReceiptReader(); reading.clearReadingCache(); });
after(() => { globalThis.fetch = originalFetch; assert.equal(networkCalls, 0); });

const input = (sha256 = "a".repeat(64)): ReceiptReadInput => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "application/pdf", sha256, orgId: "ORG-x" });

describe("round 11 Y4: receipt reading", () => {
  it("the local stand-in reads nothing, so every field is typed", async () => {
    assert.equal(providers.getReceiptReader().name, "local-none");
    const result = await reading.readReceiptForPrefill(input());
    assert.deepEqual(result.prefill, {});
    assert.deepEqual(result.read, {});
    assert.equal(result.saved, false);
    assert.equal(result.note, demoReader.NOTHING_READ_NOTE);
    const record = reading.entrySources(result, { vendor: "Spur", date: "2026-09-10", amount: 120, currency: "ZAR", vatZar: 15.65 });
    assert.ok(Object.values(record.sources).every((s) => s === "typed"));
    assert.equal(record.reader, "local-none");
  });

  it("registered example documents read their fixed values; others still read nothing", async () => {
    const sha = "b".repeat(64);
    providers.setReceiptReader(demoReader.createDemoReceiptReader({ fixtures: new Map([[sha, { vendor: { value: "Spur Steak Ranches", confidence: 0.92 } }]]) }));
    assert.deepEqual((await reading.readReceiptForPrefill(input(sha))).prefill, { vendor: "Spur Steak Ranches" });
    assert.deepEqual((await reading.readReceiptForPrefill(input())).prefill, {});
  });

  it("checks the reader's values, prefills only confident ones, and records read, corrected and typed", async () => {
    let calls = 0;
    const fake: ReceiptReader = {
      name: "fake",
      async read() {
        calls += 1;
        return {
          reader: "fake", note: "Check every value.",
          fields: {
            vendor: { value: "  Protea Hotel Fire & Ice  ", confidence: 0.97 },
            date: { value: "2026-09-31", confidence: 0.9 }, // no such day
            amount: { value: 2_350.5, confidence: 0.88 },
            currency: { value: "ZAR", confidence: 0.99 },
            vatZar: { value: 306.59, confidence: 0.4 }, // too unsure to prefill
            invoiceKind: { value: "full", confidence: 0.7 },
          },
        };
      },
    };
    providers.setReceiptReader(fake);
    const result = await reading.readReceiptForPrefill(input());
    assert.deepEqual(result.prefill, { vendor: "Protea Hotel Fire & Ice", amount: 2_350.5, currency: "ZAR", invoiceKind: "full" });
    assert.deepEqual(result.rejected, ["date"]);
    assert.deepEqual(result.read.vatZar, { value: 306.59, confidence: 0.4, prefilled: false });

    // The submission finds the reading again instead of reading twice.
    const again = await reading.readingForEntry(input());
    assert.equal(calls, 1);
    const record = reading.entrySources(again, { vendor: "Protea Hotel Fire & Ice", date: "2026-09-14", amount: 2_530.5, currency: "ZAR", vatZar: 330, invoiceKind: "full" });
    assert.deepEqual(record.sources, { vendor: "read", date: "typed", amount: "corrected", currency: "read", vatZar: "typed", invoiceKind: "read" });
    assert.deepEqual(record.confidence, { vendor: 0.97, amount: 0.88, currency: 0.99, invoiceKind: 0.7 });
    // Another organisation's upload of the same file is read for itself.
    await reading.readingForEntry({ ...input(), orgId: "ORG-y" });
    assert.equal(calls, 2);
  });

  it("no VAT is prefilled on a foreign receipt", async () => {
    providers.setReceiptReader({ name: "fake", read: async () => ({ reader: "fake", note: "", fields: { currency: { value: "USD", confidence: 0.9 }, vatZar: { value: 10, confidence: 0.9 } } }) });
    const result = await reading.readReceiptForPrefill(input());
    assert.deepEqual(result.prefill, { currency: "USD" });
  });
});
