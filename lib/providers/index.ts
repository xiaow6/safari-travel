/**
 * Single entry point for external suppliers.
 *
 * Only the demo implementations exist today, in every runtime mode: enabling
 * the model (SAFIRI_AI_MODE=live) does not enable real inventory, booking or
 * payment. A real supplier is added as another implementation of the
 * interfaces in ./types and selected here — callers do not change.
 */

import { createDemoPaymentProvider } from "./demo/payment";
import { createDemoTravelProvider } from "./demo/travel";
import type { PaymentProvider, TravelProvider } from "./types";

export type * from "./types";

let travel: TravelProvider | undefined;
let payment: PaymentProvider | undefined;

export function getTravelProvider(): TravelProvider {
  return (travel ??= createDemoTravelProvider());
}

export function getPaymentProvider(): PaymentProvider {
  return (payment ??= createDemoPaymentProvider());
}
