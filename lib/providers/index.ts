/**
 * Single entry point for external suppliers.
 *
 * Search, reservation and payment are chosen independently, so a read-only
 * inventory source can replace search while reservation and payment stay on
 * the demo implementations. Only the demo implementations exist today, in
 * every runtime mode: enabling the model (SAFIRI_AI_MODE=live) does not
 * enable real inventory, booking or payment. A real supplier is added as
 * another implementation of an interface in ./types and selected here —
 * callers do not change.
 */

import { createDemoInventoryProvider } from "./demo/inventory";
import { createDemoPaymentProvider } from "./demo/payment";
import { createDemoReservationProvider } from "./demo/reservation";
import { createDemoReceiptReader } from "./demo/receipt-reader";
import type { InventoryProvider, PaymentProvider, ReceiptReader, ReservationProvider } from "./types";
import { businessNowMs, setBusinessClock } from "../pipeline/clock";

export type * from "./types";

let inventory: InventoryProvider | undefined;
let reservation: ReservationProvider | undefined;
let payment: PaymentProvider | undefined;
let receiptReader: ReceiptReader | undefined;


/**
 * The business clock offers are quoted and expired against: the demo
 * calendar in demo mode, the real clock otherwise, unless a test replaced it.
 */
export function providerNowMs(): number {
  return businessNowMs();
}

/**
 * Tests only: replace the clock quotes are issued and expired against, for
 * example to move past a quote's expiry under the fixed demo calendar.
 * Pass nothing to restore the business clock.
 */
export function setProviderClock(now?: () => number): void {
  setBusinessClock(now);
}

/** Flight and hotel search. */
export function getInventoryProvider(): InventoryProvider {
  return (inventory ??= createDemoInventoryProvider({ now: providerNowMs }));
}

/** Holds and cancellations. */
export function getReservationProvider(): ReservationProvider {
  return (reservation ??= createDemoReservationProvider({ now: providerNowMs }));
}

/** Charges and payment lookup. */
export function getPaymentProvider(): PaymentProvider {
  return (payment ??= createDemoPaymentProvider({ now: providerNowMs }));
}

/**
 * Receipt reading (round 11 Y4): the local stand-in, which reads nothing,
 * in every runtime mode. A real reader is another ReceiptReader selected
 * here (docs/INTEGRATIONS.zh-CN.md).
 */
export function getReceiptReader(): ReceiptReader {
  return (receiptReader ??= createDemoReceiptReader());
}

/** Tests only: replace the receipt reader; pass nothing to restore the stand-in. */
export function setReceiptReader(reader?: ReceiptReader): void {
  receiptReader = reader;
}
