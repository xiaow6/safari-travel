/**
 * Change and cancellation requests on a booked trip (Navan study R14).
 *
 * They run on the booking state machine; there is no second one:
 *
 *   distribute | done ──request-change / request-cancellation──▶ approve
 *   approve ──approve──▶ (dual: finance-approve ──finance-approve──▶) carried out ──▶ distribute | done
 *                                                                   (cancellation ──▶ cancelled)
 *   approve | finance-approve ──decline / finance-decline──▶ back to distribute | done, nothing changed
 *
 * The request opens a new approval round on the route the trip used (a
 * self-service trip goes to the manager, as a price re-approval does), with
 * the same conflict-of-interest rules. The same operation keys, gate checks
 * and expectedStage / expectedApprovalRound protection apply.
 *
 * On approval it is carried out through the provider seam: the demo
 * reservation provider cancels and re-reserves the legs and the demo payment
 * provider settles an additional charge or a refund. Everything is
 * simulated: no supplier or card is contacted.
 *
 * A change is priced when it is requested and carried out at that price.
 *
 * Linked expense claim (a claim whose sourceTripId is this trip): a change
 * leaves it alone. A cancellation marks it (`sourceBookingCancelled`, audit
 * `expense:source-booking-cancelled`) but does not close or edit it: costs
 * incurred before the cancellation, such as taxis or meals, may still be
 * claimed. The booking's refund is a card refund, not an expense line.
 */
import { appendAudit, db, newId } from "../db/store";
import type { BookingLeg, Trip, TripChangeRequest } from "../db/schema";
import { getPaymentProvider, getReservationProvider, getInventoryProvider } from "../providers";
import { resolveIssuedOffer } from "../providers/issued";
import { legFromFlightOffer, legFromHotelOffer, legFromOffer } from "../providers/offer-legs";
import type { CabinClass } from "../providers/types";
import { cleanJustification, MIN_JUSTIFICATION_CHARS } from "../policy/justification";
import { refreshTripPolicy } from "../policy/state";
import { vatForBookingLeg } from "../tax/vat";
import { addDays, daysBetween, isoDate } from "../travel/time";
import { businessNowIso } from "./clock";
import { auditConflicts, createApprovalWorkflow } from "./approval";
import { auditDelegations } from "../org/out-of-office";
import type { StageKey } from "./stages";

export const CHANGE_REQUEST_OPS = new Set(["request-change", "request-cancellation"]);
const REQUEST_STAGES = new Set<StageKey>(["distribute", "done"]);

export class ChangeRequestError extends Error {
  constructor(message: string, readonly code: string, readonly status = 409) {
    super(message);
    this.name = "ChangeRequestError";
  }
}

export function pendingChangeRequest(trip: Trip): TripChangeRequest | undefined {
  return trip.changeRequests?.find((request) => request.status === "pending");
}

const isLive = (leg: BookingLeg) => leg.status !== "cancelled";
const sum = (legs: readonly BookingLeg[]) => legs.reduce((total, leg) => total + (Number.isFinite(leg.amountZar) ? leg.amountZar : 0), 0);
const str = (value: unknown) => (typeof value === "string" ? value : "");
const day = (value: string) => value.slice(0, 10);
const withDay = (original: string, date: string) => `${date}${original.slice(10)}`;

/* ------------------------------------------------------------------ */
/* Request                                                              */
/* ------------------------------------------------------------------ */

/**
 * The owner asks for a change or a cancellation. Prices the change, resolves
 * the approvers and moves the trip to the approval stage of a new round.
 * Throws ChangeRequestError, ApprovalRoutingError or "actor not allowed";
 * the trip is unchanged when it throws.
 */
export async function openChangeRequest(trip: Trip, stageKey: StageKey, opKey: string, actorId: string, args: Record<string, unknown> = {}): Promise<Trip> {
  if (actorId !== trip.ownerId) throw new Error("actor not allowed: only the trip's owner can request a change or cancellation.");
  if (!REQUEST_STAGES.has(stageKey) || trip.status !== "booked" || !trip.paymentRecord) {
    throw new ChangeRequestError("Only a booked and paid trip can be changed or cancelled.", "change_not_allowed");
  }
  if (pendingChangeRequest(trip)) throw new ChangeRequestError("This trip already has a change or cancellation waiting for approval.", "change_pending");
  const reason = cleanJustification(args.reason);
  if (!reason) throw new ChangeRequestError(`Give a reason of at least ${MIN_JUSTIFICATION_CHARS} characters.`, "reason_required", 422);

  const type: TripChangeRequest["type"] = opKey === "request-cancellation" ? "cancellation" : "change";
  const currentTotalZar = sum(trip.bookings.filter(isLive));
  let legs: TripChangeRequest["legs"];
  let dates: { newStartDate: string; newEndDate: string } | undefined;
  if (type === "cancellation") {
    legs = trip.bookings.flatMap((from, legIndex) => (isLive(from) ? [{ legIndex, action: "cancel" as const, from: structuredClone(from) }] : []));
  } else if (args.offerId !== undefined || args.legIndex !== undefined) {
    legs = [await offerChange(trip, args)];
  } else if (args.startDate !== undefined || args.endDate !== undefined) {
    dates = newDates(trip, args);
    legs = await dateChange(trip, dates.newStartDate, dates.newEndDate);
  } else {
    throw new ChangeRequestError("Give new dates (startDate, endDate) or a leg and an offer (legIndex, offerId).", "change_invalid", 400);
  }
  const replaced = legs.filter((leg) => leg.action === "replace");
  const proposedTotalZar = type === "cancellation" ? 0 : currentTotalZar - sum(replaced.map((leg) => leg.from)) + sum(replaced.map((leg) => leg.to!));

  // Approvers first: an unroutable request is refused before anything changes.
  const round = (trip.approvalWorkflow?.round ?? 1) + 1;
  const kind = trip.approvalWorkflow?.kind === "dual" ? "dual" : "single";
  const workflow = createApprovalWorkflow(trip, kind);
  workflow.round = round;

  const request: TripChangeRequest = {
    id: newId("CHG"),
    type,
    reason,
    requestedBy: actorId,
    requestedAt: businessNowIso(),
    fromStage: stageKey as TripChangeRequest["fromStage"],
    round,
    status: "pending",
    ...(dates ?? {}),
    legs,
    currentTotalZar,
    proposedTotalZar,
    deltaZar: type === "cancellation" ? -trip.paymentRecord.chargedZar : proposedTotalZar - currentTotalZar,
  };
  trip.approvalWorkflow = workflow;
  (trip.changeRequests ??= []).push(request);
  trip.stage = "approve";
  trip.updatedAt = new Date().toISOString();
  auditConflicts(trip, actorId);
  auditDelegations(trip, actorId);
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: "trip:change:requested",
    subjectKind: "trip", subjectId: trip.id,
    payload: {
      changeRequestId: request.id, type, reason, round, fromStage: request.fromStage, businessAt: request.requestedAt,
      currentTotalZar, proposedTotalZar, deltaZar: request.deltaZar,
      legs: legs.map((leg) => ({ legIndex: leg.legIndex, action: leg.action, vendor: leg.from.vendor, fromZar: leg.from.amountZar, toZar: leg.to?.amountZar ?? null })),
      approvers: workflow.steps.map((step) => `${step.key}:${step.actorId}`),
    },
  });
  return trip;
}

/** A different offer for one leg: an unexpired offer the server issued to this trip. */
async function offerChange(trip: Trip, args: Record<string, unknown>): Promise<TripChangeRequest["legs"][number]> {
  const legIndex = Number(args.legIndex);
  const from = Number.isInteger(legIndex) ? trip.bookings[legIndex] : undefined;
  if (!from || !isLive(from) || (from.kind !== "flight" && from.kind !== "hotel")) {
    throw new ChangeRequestError("legIndex must name a flight or hotel leg of this trip.", "change_invalid", 400);
  }
  const check = await resolveIssuedOffer(trip, args.offerId);
  if (!check.ok) throw new ChangeRequestError(check.message, check.code);
  if (check.found.kind !== from.kind) throw new ChangeRequestError(`Offer ${String(args.offerId)} is a ${check.found.kind}, not a ${from.kind}.`, "offer_kind_mismatch");
  if (check.found.offer.offerId === from.offerId) throw new ChangeRequestError("That offer is already booked.", "change_invalid", 400);
  return { legIndex, action: "replace", from: structuredClone(from), to: legFromOffer(check.found, { origin: trip.origin, destination: trip.destination }) };
}

function newDates(trip: Trip, args: Record<string, unknown>): { newStartDate: string; newEndDate: string } {
  let start: string;
  let end: string;
  try {
    start = args.startDate === undefined ? day(trip.startDate) : isoDate(args.startDate, "startDate");
    end = args.endDate === undefined ? day(trip.endDate) : isoDate(args.endDate, "endDate");
  } catch (error) {
    throw new ChangeRequestError((error as Error).message, "change_invalid", 400);
  }
  if (end < start) throw new ChangeRequestError("endDate must not be before startDate.", "change_invalid", 400);
  if (start === day(trip.startDate) && end === day(trip.endDate)) throw new ChangeRequestError("Those are the trip's current dates.", "change_invalid", 400);
  return { newStartDate: start, newEndDate: end };
}

/**
 * New dates: every flight and hotel is searched again on the new dates with
 * the same supplier (same flight number, same hotel). Outbound flights move
 * with the start date, return flights with the end date. Legs without search
 * details (built-in scenario fixtures) are re-dated at the same price per
 * night. Ground and visa legs are kept.
 */
async function dateChange(trip: Trip, start: string, end: string): Promise<TripChangeRequest["legs"]> {
  const inventory = getInventoryProvider();
  const vatContext = { origin: trip.origin, destination: trip.destination };
  const oldStart = day(trip.startDate);
  const oldEnd = day(trip.endDate);
  const shift = daysBetween(oldStart, start);
  const legs: TripChangeRequest["legs"] = [];
  for (const [legIndex, from] of trip.bookings.entries()) {
    if (!isLive(from) || (from.kind !== "flight" && from.kind !== "hotel")) continue;
    const m = from.metadata ?? {};
    let to: BookingLeg | undefined;
    if (from.kind === "flight" && from.offerId && m.from && m.to && m.date && m.flightCode) {
      const oldDate = day(str(m.date));
      const date = oldDate === oldEnd && oldEnd !== oldStart ? end : oldDate === oldStart ? start : addDays(oldDate, shift);
      const { offers } = await inventory.searchFlights({
        origin: str(m.from), destination: str(m.to), passengers: Number(m.pax) || trip.travellerIds.length || 1,
        cabin: (str(m.cabin) || str(m.class) || "eco") as CabinClass, departureDate: date,
      });
      const offer = offers.find((o) => o.flightCode === m.flightCode && o.carrier === from.vendor);
      if (!offer) throw new ChangeRequestError(`${from.vendor} ${str(m.flightCode)} is not offered on ${date}.`, "change_unavailable");
      to = legFromFlightOffer(offer, vatContext);
    } else if (from.kind === "hotel" && from.offerId && m.city && m.checkIn) {
      const { offers } = await inventory.searchHotels({ city: str(m.city), checkIn: start, checkOut: end === start ? addDays(start, 1) : end, rooms: Number(m.rooms) || 1 });
      const offer = offers.find((o) => o.name === from.vendor);
      if (!offer) throw new ChangeRequestError(`${from.vendor} has no room for ${start} – ${end}.`, "change_unavailable");
      to = legFromHotelOffer(offer, vatContext);
    } else {
      to = redated(from, start, end, oldStart, oldEnd, vatContext);
    }
    legs.push({ legIndex, action: "replace", from: structuredClone(from), to });
  }
  if (legs.length === 0) throw new ChangeRequestError("This trip has no flight or hotel to move.", "change_invalid", 400);
  return legs;
}

/**
 * A fixture leg (no search offer) moved to new dates: a flight keeps its
 * price, its outbound segment moves to the start date and its return to the
 * end date; a hotel keeps its price per night.
 */
function redated(from: BookingLeg, start: string, end: string, oldStart: string, oldEnd: string, vatContext: { origin?: string; destination?: string }): BookingLeg {
  const metadata: Record<string, unknown> = structuredClone(from.metadata ?? {});
  const move = (value: unknown, fallback: string) => {
    if (typeof value !== "string" || value.length < 10) return value;
    const date = day(value) === oldEnd && oldEnd !== oldStart ? end : day(value) === oldStart ? start : fallback;
    return withDay(value, date);
  };
  let amountZar = from.amountZar;
  if (from.kind === "flight") {
    if (metadata.date !== undefined) metadata.date = move(metadata.date, start);
    if (metadata.returnDate !== undefined) metadata.returnDate = move(metadata.returnDate, end);
    if (Array.isArray(metadata.segments)) {
      metadata.segments = (metadata.segments as Array<Record<string, unknown>>).map((segment, i, all) =>
        ({ ...segment, date: move(segment.date, i === all.length - 1 && all.length > 1 ? end : start) }));
    }
  } else if (from.kind === "hotel") {
    const oldNights = typeof metadata.nights === "number" && metadata.nights > 0 ? metadata.nights : Math.max(1, daysBetween(oldStart, oldEnd));
    const nights = Math.max(1, daysBetween(start, end));
    amountZar = Math.round((from.amountZar / oldNights) * nights);
    metadata.nights = nights;
    if (metadata.checkIn !== undefined) metadata.checkIn = start;
    if (metadata.checkOut !== undefined) metadata.checkOut = end;
  }
  const leg: BookingLeg = { ...structuredClone(from), amountZar, metadata, status: "draft", reference: undefined, heldUntil: undefined };
  const vat = vatForBookingLeg(leg, vatContext);
  return { ...leg, vatZar: vat.vatZar, vatCategory: vat.category };
}

/* ------------------------------------------------------------------ */
/* Decision                                                             */
/* ------------------------------------------------------------------ */

/**
 * An approver decides the pending request with the stage's own operation
 * (approve / decline, finance-approve / finance-decline). The caller has
 * already checked that `actorId` holds the current gate.
 */
export async function decideChangeRequest(trip: Trip, stageKey: StageKey, opKey: string, actorId: string, note?: string): Promise<Trip> {
  const request = pendingChangeRequest(trip)!;
  const approve = opKey === "approve" || opKey === "finance-approve";
  const decline = opKey === "decline" || opKey === "finance-decline";
  if (!approve && !decline) throw new Error(`operation "${opKey}" not allowed while a change request is waiting for a decision`);
  const dual = trip.approvalWorkflow?.kind === "dual";
  const hint = stageKey === "finance-approve" ? "cfo" : dual ? "dept-head" : "manager";
  const decision = approve ? "approve" : "decline";
  const decidedAt = businessNowIso();
  trip.approvals.push({ stepId: stageKey, round: request.round, approverId: actorId, decision, ...(note ? { note } : {}), decidedAt });
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: `approval:${decision}:${hint}`,
    subjectKind: "trip", subjectId: trip.id,
    payload: { stage: stageKey, opKey, note, changeRequestId: request.id, type: request.type },
  });

  if (decline) {
    Object.assign(request, { status: "declined", decidedBy: actorId, decidedAt, ...(note ? { note } : {}) });
    trip.stage = request.fromStage;
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "human", action: "trip:change:declined",
      subjectKind: "trip", subjectId: trip.id,
      payload: { changeRequestId: request.id, type: request.type, stage: stageKey, note: note ?? null },
    });
  } else if (stageKey === "approve" && dual) {
    trip.stage = "finance-approve";
    // The same entry as a booking's first decision, so the finance approver is asked.
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "human", action: "stage:approve:approve",
      subjectKind: "trip", subjectId: trip.id, payload: { stage: stageKey, opKey, changeRequestId: request.id, businessAt: decidedAt },
    });
  } else {
    Object.assign(request, { decidedBy: actorId, decidedAt, ...(note ? { note } : {}) });
    await carryOut(trip, request, actorId);
  }
  trip.updatedAt = new Date().toISOString();
  return trip;
}

/* ------------------------------------------------------------------ */
/* Fulfilment (simulated)                                               */
/* ------------------------------------------------------------------ */

async function carryOut(trip: Trip, request: TripChangeRequest, actorId: string): Promise<void> {
  const reservations = getReservationProvider();
  const payments = getPaymentProvider();
  const cancelledReferences: string[] = [];
  const newReferences: string[] = [];
  const key = (part: string) => `change:${request.id}:${part}`;

  for (const entry of request.legs) {
    const current = trip.bookings[entry.legIndex];
    if (current.reference) {
      const result = await reservations.cancel({ tripId: trip.id, kind: current.kind, reference: current.reference, idempotencyKey: key(`cancel:${entry.legIndex}`) });
      cancelledReferences.push(result.reference);
    }
    if (entry.action === "cancel") {
      current.status = "cancelled";
      current.heldUntil = undefined;
      continue;
    }
    const to = structuredClone(entry.to!);
    const reserved = await reservations.reserve({
      tripId: trip.id, legIndex: entry.legIndex, kind: to.kind, vendor: to.vendor, amountZar: to.amountZar,
      ...(to.offerId ? { offerId: to.offerId } : {}), travellerIds: [...trip.travellerIds], idempotencyKey: key(`reserve:${entry.legIndex}`),
    });
    // Paid as part of this request, so confirmed straight away.
    trip.bookings[entry.legIndex] = { ...to, reference: reserved.reference, status: "confirmed", heldUntil: undefined };
    newReferences.push(reserved.reference);
  }

  // Settle the difference: an additional charge or a refund (never more than was paid).
  const record = trip.paymentRecord!;
  const paymentDeltaZar = request.type === "cancellation" ? -record.chargedZar : Math.max(request.deltaZar, -record.chargedZar);
  let paymentReference: string | null = null;
  if (paymentDeltaZar !== 0) {
    const amount = { amount: Math.abs(paymentDeltaZar), currency: "ZAR" as const };
    const result = paymentDeltaZar > 0
      ? await payments.charge({ tripId: trip.id, amount, idempotencyKey: key("charge"), description: `Change ${request.id}` })
      : await payments.refund({ tripId: trip.id, amount, originalReference: record.reference, idempotencyKey: key("refund"), description: `${request.type === "cancellation" ? "Cancellation" : "Change"} ${request.id}` });
    if (result.status !== "settled") throw new Error(`Payment not settled: ${result.failureReason ?? result.status}.`);
    paymentReference = result.reference;
    (record.adjustments ??= []).push({
      kind: paymentDeltaZar > 0 ? "charge" : "refund", amountZar: amount.amount, reference: result.reference,
      settledAt: result.settledAt ?? businessNowIso(), changeRequestId: request.id,
    });
    record.chargedZar += paymentDeltaZar;
  }

  trip.totalZar = sum(trip.bookings.filter(isLive));
  trip.approvedCapZar = trip.totalZar;
  if (request.newStartDate) trip.startDate = withDay(trip.startDate, request.newStartDate);
  if (request.newEndDate) trip.endDate = withDay(trip.endDate, request.newEndDate);
  if (request.type === "cancellation") {
    trip.status = "cancelled";
    trip.stage = "cancelled";
    markLinkedClaims(trip, request, -paymentDeltaZar, actorId);
  } else {
    trip.stage = request.fromStage;
  }
  refreshTripPolicy(trip);
  request.status = "completed";
  request.result = { completedAt: businessNowIso(), paymentDeltaZar, paymentReference, cancelledReferences, newReferences };
  appendAudit({
    orgId: trip.orgId, actorId: "SYSTEM", actorKind: "system", action: "trip:change:completed",
    subjectKind: "trip", subjectId: trip.id,
    payload: {
      changeRequestId: request.id, type: request.type, approvedBy: actorId, simulated: true,
      reservationProvider: reservations.id, paymentProvider: payments.id,
      paymentDeltaZar, paymentReference, cancelledReferences, newReferences, totalZar: trip.totalZar,
      chargedZar: record.chargedZar, startDate: trip.startDate, endDate: trip.endDate,
    },
  });
}

function markLinkedClaims(trip: Trip, request: TripChangeRequest, refundedZar: number, actorId: string): void {
  const at = businessNowIso();
  for (const claim of db.state.trips.filter((candidate) => candidate.pipeline === "expense" && candidate.sourceTripId === trip.id)) {
    claim.sourceBookingCancelled = { at, changeRequestId: request.id, refundedZar };
    claim.updatedAt = at;
    appendAudit({
      orgId: claim.orgId, actorId, actorKind: "human", action: "expense:source-booking-cancelled",
      subjectKind: "trip", subjectId: claim.id,
      payload: { bookingTripId: trip.id, changeRequestId: request.id, refundedZar, claimStage: claim.stage ?? null },
    });
  }
}
