/**
 * Demo reservation provider: stable simulated references and a fixed hold
 * window. Never contacts a real supplier.
 */

import { demoReference } from "../../agents/demo-reference";
import { calendarNowMs } from "../../pipeline/calendar";
import type {
  CancellationRequest,
  CancellationResult,
  ReservationProvider,
  ReservationRequest,
  ReservationResult,
} from "../types";

/** Simulated holds last one business day. */
export const DEMO_HOLD_TTL_MS = 24 * 60 * 60 * 1000;

/** Reference prefixes shown to users; anything not a flight or hotel is a ground voucher. */
function referencePrefix(kind: ReservationRequest["kind"]): string {
  return kind === "flight" ? "PNR" : kind === "hotel" ? "HTL" : "GRD";
}

/** Business clock: the fixed demo calendar when it applies (../../pipeline/calendar.ts), wall time otherwise. */
function businessNow(): number {
  return calendarNowMs();
}

export interface DemoReservationProviderOptions {
  /** Clock used to stamp hold expiry. Defaults to the business clock. */
  now?: () => number;
}

export function createDemoReservationProvider(options: DemoReservationProviderOptions = {}): ReservationProvider {
  const now = options.now ?? businessNow;
  return {
    id: "demo",
    holdTtlMs: DEMO_HOLD_TTL_MS,

    async reserve(request: ReservationRequest): Promise<ReservationResult> {
      return {
        reference: demoReference(referencePrefix(request.kind), request.tripId, request.legIndex, request.vendor, request.amountZar),
        status: "held",
        holdExpiresAt: new Date(now() + DEMO_HOLD_TTL_MS).toISOString(),
      };
    },

    async cancel(request: CancellationRequest): Promise<CancellationResult> {
      return { reference: request.reference, status: "cancelled", cancelledAt: new Date(now()).toISOString() };
    },
  };
}
