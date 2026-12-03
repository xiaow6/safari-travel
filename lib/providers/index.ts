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
import type { InventoryProvider, PaymentProvider, ReservationProvider } from "./types";

export type * from "./types";

let inventory: InventoryProvider | undefined;
let reservation: ReservationProvider | undefined;
let payment: PaymentProvider | undefined;

/** Flight and hotel search. */
export function getInventoryProvider(): InventoryProvider {
  return (inventory ??= createDemoInventoryProvider());
}

/** Holds and cancellations. */
export function getReservationProvider(): ReservationProvider {
  return (reservation ??= createDemoReservationProvider());
}

/** Charges and payment lookup. */
export function getPaymentProvider(): PaymentProvider {
  return (payment ??= createDemoPaymentProvider());
}
