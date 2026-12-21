/**
 * Demo payment provider: always settles in ZAR on a fixed test card and
 * returns a stable simulated reference. Makes no network requests.
 */

import { demoReference } from "../../agents/demo-reference";
import { db } from "../../db/store";
import type { Trip } from "../../db/schema";
import type { PaymentProvider, PaymentRequest, PaymentResult } from "../types";

export const DEMO_CARD_LAST4 = "4242";

type RecordedPayment = NonNullable<Trip["paymentRecord"]>;

export interface DemoPaymentProviderOptions {
  /** Where previously settled demo payments are found. Defaults to the local trip store. */
  findRecorded?: (reference: string) => RecordedPayment | undefined;
  /** Business clock for settlement times. Defaults to the real clock. */
  now?: () => number;
}

function findInStore(reference: string): RecordedPayment | undefined {
  return db.state.trips.find((trip) => trip.paymentRecord?.reference === reference)?.paymentRecord;
}

export function createDemoPaymentProvider(options: DemoPaymentProviderOptions = {}): PaymentProvider {
  const findRecorded = options.findRecorded ?? findInStore;
  const now = options.now ?? Date.now;
  return {
    id: "demo",

    async charge(request: PaymentRequest): Promise<PaymentResult> {
      if (request.amount.currency !== "ZAR") {
        throw new Error(`Demo payments are ZAR only (received ${request.amount.currency}).`);
      }
      return {
        // A change request's additional charge carries its own key; the original charge keeps its old reference.
        reference: demoReference("CHG", request.tripId, request.amount.amount, ...(request.idempotencyKey.startsWith("change:") ? [request.idempotencyKey] : [])),
        status: "settled",
        amount: { ...request.amount },
        settledAt: new Date(now()).toISOString(),
        cardLast4: DEMO_CARD_LAST4,
      };
    },

    async refund(request) {
      if (request.amount.currency !== "ZAR") {
        throw new Error(`Demo refunds are ZAR only (received ${request.amount.currency}).`);
      }
      if (!(request.amount.amount > 0)) throw new Error("A refund must be a positive amount.");
      return {
        reference: demoReference("RFD", request.tripId, request.originalReference, request.amount.amount),
        status: "settled",
        amount: { ...request.amount },
        settledAt: new Date(now()).toISOString(),
        cardLast4: DEMO_CARD_LAST4,
      };
    },

    async getPayment(reference: string): Promise<PaymentResult | undefined> {
      const record = findRecorded(reference);
      if (!record) return undefined;
      return {
        reference: record.reference,
        status: "settled",
        amount: { amount: record.chargedZar, currency: "ZAR" },
        settledAt: record.settledAt,
        cardLast4: record.cardLast4,
      };
    },
  };
}
