/**
 * Manual fulfilment desk (round 10, G1). The pilot has no live supplier, so
 * the pipeline's book and pay steps are simulated; a person with the travel
 * desk permission then buys the real tickets and rooms and records here, per
 * booked leg:
 *   the supplier and its reference (PNR, ticket number, hotel confirmation),
 *   the price actually paid and its currency (rand from the reference rate
 *   table, lib/expenses/fx-rates.ts, or typed), the e-ticket or voucher
 *   (receipt file storage), and that the leg is issued.
 *
 * This is a record on trip.fulfilment, not a stage: the trip keeps its stage
 * (distribute or done) and status (booked). It is open while the trip is
 * booked and no change request is waiting; a carried-out change replaces legs,
 * and records of legs that no longer exist are kept but shown as superseded.
 *
 * Price differences: paid − approved is recorded on every item. An increase
 * above the organisation's tolerance (either limit; default 5 % or R 500)
 * goes back to the approver (the last approval step of the trip's route, else
 * the owner's manager, else an administrator), who approves or declines it
 * before the item can be issued. Someone may not decide a price they recorded.
 *
 * Who: the travel desk (User.travelDesk, granted by an administrator) and
 * administrators record and issue. The approver decides price reviews. The
 * owner, their delegate and the travellers see the issued items and download
 * the documents; amounts only for those who see the trip in full.
 *
 * Every change is audited (travel-desk:*). When every current leg is issued
 * the owner and travellers get an e-mail through the outbox.
 */
import type { BookingLeg, FulfilmentItem, FulfilmentTolerance, Trip, User } from "../db/schema";
import { appendAudit, db } from "../db/store";
import { businessNowIso, businessToday } from "../pipeline/clock";
import { canViewTrip, holdsGrantFrom, tripAccess } from "../auth/access";
import { convert } from "../expenses/fx-rates";
import { CURRENCIES } from "../expenses/entry";
import { dayText, randText } from "../expenses/types";
import { queuePersonEmail, tripPage } from "./outbox";
import { identityGaps, legDetails } from "./desk-identity";

export const DEFAULT_TOLERANCE = { percent: 5, zar: 500 } as const;
export const MAX_TOLERANCE_PERCENT = 100;
export const MAX_TOLERANCE_ZAR = 1_000_000;

export class FulfilmentError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly field?: string, readonly extra?: Record<string, unknown>) {
    super(message);
  }
}

const nowIso = () => new Date().toISOString();
const round2 = (value: number) => Math.round(value * 100) / 100;
const fullName = (user: User | undefined) => (user ? `${user.firstName} ${user.lastName}` : null);
const userOf = (id: string | undefined) => (id ? db.state.users.find((user) => user.id === id) : undefined);
const KIND_WORDS: Record<BookingLeg["kind"], string> = { flight: "flight", hotel: "hotel", ground: "ground transport", visa: "visa", meal: "meal" };

/** "Thandi Nkosi", "Thandi Nkosi and Sipho Dlamini", "Thandi Nkosi and 4 others": the people travelling. */
export function travellersText(trip: Trip): string {
  const names = [...new Set(trip.travellerIds?.length ? trip.travellerIds : [trip.ownerId])].map((id) => fullName(userOf(id)) ?? "a colleague");
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]} and ${names.length - 1} others`;
}
const supplierText = (vendor: string | undefined) => (vendor?.trim() ? ` (${vendor.trim()})` : "");

/* ------------------------------------------------------------------ */
/* Who                                                                  */
/* ------------------------------------------------------------------ */

/** Records and issues tickets: the travel desk permission, or an administrator. */
export const isTravelDesk = (user: User) => !user.deactivatedAt && (user.role === "admin" || Boolean(user.travelDesk));

/** Sees the issued items of a trip: the desk, and anyone who may see the trip. */
export const canSeeFulfilment = (user: User, trip: Trip) => trip.orgId === user.orgId && (isTravelDesk(user) || canViewTrip(user, trip));

/* ------------------------------------------------------------------ */
/* Tolerance                                                            */
/* ------------------------------------------------------------------ */

export function toleranceFor(orgId: string): { percent: number; zar: number; updatedAt: string | null; updatedBy: string | null; isDefault: boolean } {
  const saved = db.state.organizations.find((org) => org.id === orgId)?.fulfilmentTolerance;
  return saved
    ? { percent: saved.percent, zar: saved.zar, updatedAt: saved.updatedAt, updatedBy: saved.updatedBy, isDefault: false }
    : { ...DEFAULT_TOLERANCE, updatedAt: null, updatedBy: null, isDefault: true };
}

/** PATCH body { percent?, zar?, updatedAt? }. Must run inside db.tx. */
export function updateTolerance(admin: User, body: Record<string, unknown>): { tolerance: ReturnType<typeof toleranceFor>; changed: string[] } {
  const extra = Object.keys(body).find((key) => !["percent", "zar", "updatedAt"].includes(key));
  if (extra) throw new FulfilmentError(`Unknown setting "${extra}".`, 400, undefined, extra);
  const current = toleranceFor(admin.orgId);
  if (body.updatedAt !== undefined && body.updatedAt !== current.updatedAt) {
    throw new FulfilmentError("Someone else changed the price tolerance; reload and try again.", 409, "settings_changed", undefined, { current });
  }
  const read = (key: "percent" | "zar", max: number, words: string) => {
    if (body[key] === undefined) return current[key];
    const value = body[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) throw new FulfilmentError(`The ${words} must be a number from 0 to ${max.toLocaleString("en-ZA")}.`, 400, undefined, key);
    return round2(value);
  };
  const next: FulfilmentTolerance = { percent: read("percent", MAX_TOLERANCE_PERCENT, "percentage"), zar: read("zar", MAX_TOLERANCE_ZAR, "rand amount"), updatedAt: nowIso(), updatedBy: admin.id };
  const changed = (["percent", "zar"] as const).filter((key) => next[key] !== current[key]);
  const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId)!;
  org.fulfilmentTolerance = next;
  appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:fulfilment-tolerance:update", subjectKind: "policy", subjectId: admin.orgId, payload: { percent: next.percent, zar: next.zar, changed } });
  return { tolerance: toleranceFor(admin.orgId), changed };
}

/** Above the tolerance when the increase is more than either limit. Decreases never need a decision. */
export function overTolerance(orgId: string, approvedZar: number, paidZar: number): boolean {
  const difference = round2(paidZar - approvedZar);
  if (difference <= 0) return false;
  const { percent, zar } = toleranceFor(orgId);
  return difference > zar || (approvedZar > 0 ? (difference / approvedZar) * 100 > percent : true);
}

/* ------------------------------------------------------------------ */
/* The desk grant                                                       */
/* ------------------------------------------------------------------ */

/** Grant or withdraw the travel desk permission. Must run inside db.tx. */
export function setTravelDesk(admin: User, subject: User, granted: boolean): boolean {
  if (subject.orgId !== admin.orgId) throw new FulfilmentError("user not found", 404);
  if (Boolean(subject.travelDesk) === granted) return false;
  if (granted) subject.travelDesk = { grantedBy: admin.id, grantedAt: nowIso() };
  else delete subject.travelDesk;
  appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: granted ? "admin:travel-desk:grant" : "admin:travel-desk:revoke", subjectKind: "user", subjectId: subject.id, payload: {} });
  return true;
}

/* ------------------------------------------------------------------ */
/* Legs and items                                                       */
/* ------------------------------------------------------------------ */

/** Ties a record to a leg: the offer it was booked from, else its position and kind. */
export const legKey = (leg: BookingLeg, index: number) => (leg.offerId ? `offer:${leg.offerId}` : `leg:${index}:${leg.kind}`);

const currentLegs = (trip: Trip) => trip.bookings
  .map((leg, index) => ({ leg, index, key: legKey(leg, index) }))
  .filter(({ leg }) => leg.status !== "cancelled");

/** Booked and paid (simulated), no change waiting: the desk can work on it. */
export function deskOpen(trip: Trip): boolean {
  return (trip.pipeline ?? "booking") === "booking" && trip.status === "booked" && (trip.stage === "distribute" || trip.stage === "done") && Boolean(trip.paymentRecord);
}

const pendingChange = (trip: Trip) => (trip.changeRequests ?? []).some((request) => request.status === "pending");

/** In the desk's queue: open, or booked with a change or cancellation waiting for its decision (shown as change-pending). */
const deskVisible = (trip: Trip) => deskOpen(trip) || ((trip.pipeline ?? "booking") === "booking" && trip.status === "booked" && Boolean(trip.paymentRecord) && pendingChange(trip));

/** Who decides a price above tolerance. */
export function priceApproverFor(trip: Trip, recorderId?: string): string | null {
  // Nobody decides a price on a trip they asked for or travel on (a
  // self-service trip's own confirmation included): it goes up the line.
  // Nor the person who recorded the price (decidePrice refuses own_price).
  const onTrip = new Set<string>([trip.ownerId, ...(trip.travellerIds ?? []), ...(recorderId ? [recorderId] : [])]);
  const active = (id: string | undefined) => {
    const user = userOf(id);
    return user && user.orgId === trip.orgId && !user.deactivatedAt && !onTrip.has(user.id) ? user.id : null;
  };
  const steps = (trip.approvalWorkflow?.steps ?? []).filter((step) => step.key === "approve" || step.key === "finance-approve");
  for (const step of [...steps].reverse()) { const id = active(step.actorId); if (id) return id; }
  const decided = [...trip.approvals].reverse().find((decision) => decision.decision === "approve" || decision.decision === "approve-with-note");
  if (decided && active(decided.approverId)) return decided.approverId;
  const manager = active(userOf(trip.ownerId)?.managerId);
  if (manager) return manager;
  return db.state.users.find((user) => user.orgId === trip.orgId && user.role === "admin" && !user.deactivatedAt && !onTrip.has(user.id))?.id ?? null;
}

function missingFor(item: FulfilmentItem | undefined, kind: BookingLeg["kind"]): string[] {
  const missing: string[] = [];
  if (!item?.supplierReference) missing.push(kind === "hotel" ? "the hotel's confirmation number" : "the supplier's reference");
  if (!item?.paid) missing.push("the price paid");
  if (kind === "flight" && !item?.file) missing.push("the e-ticket");
  if (item?.priceReview?.state === "pending") missing.push("the approver's decision on the price");
  if (item?.priceReview?.state === "declined") missing.push("a new price: the approver declined this one");
  return missing;
}

function itemView(trip: Trip, leg: BookingLeg, index: number, item: FulfilmentItem | undefined, showAmounts: boolean) {
  const key = legKey(leg, index);
  const missing = item?.status === "issued" ? [] : missingFor(item, leg.kind);
  const fileUrl = item?.file ? `/api/travel-desk/trips/${encodeURIComponent(trip.id)}/items/${encodeURIComponent(key)}/file` : null;
  return {
    legKey: key,
    kind: leg.kind,
    vendor: leg.vendor,
    /** Route, dates, times, flight numbers, check-in/out, nights, rooms (lib/org/desk-identity.ts legDetails). */
    details: legDetails(trip, leg),
    /** The simulated reference the pipeline assigned; not a real booking. */
    simulatedReference: leg.reference ?? null,
    supplier: item?.supplier ?? null,
    supplierReference: item?.supplierReference ?? null,
    approvedZar: showAmounts ? (item?.approvedZar ?? leg.amountZar) : null,
    paid: showAmounts && item?.paid ? item.paid : null,
    differenceZar: showAmounts ? (item?.differenceZar ?? null) : null,
    differencePercent: showAmounts ? (item?.differencePercent ?? null) : null,
    overTolerance: showAmounts && item?.paid ? overTolerance(trip.orgId, item.approvedZar, item.paid.amountZar) : null,
    priceReview: showAmounts && item?.priceReview
      ? { ...item.priceReview, approverName: fullName(userOf(item.priceReview.approverId)), decidedByName: fullName(userOf(item.priceReview.decidedBy)) }
      : null,
    file: item?.file ? { name: item.file.name, contentType: item.file.contentType, size: item.file.size, uploadedAt: item.file.uploadedAt } : null,
    fileUrl,
    note: showAmounts ? (item?.note ?? null) : null,
    status: item?.status ?? "open",
    issuedAt: item?.issuedAt ?? null,
    issuedBy: item?.issuedBy ?? null,
    issuedByName: fullName(userOf(item?.issuedBy)),
    /** What is still needed before it can be issued, in words. */
    missing,
    canIssue: item?.status !== "issued" && missing.length === 0,
    updatedAt: item?.updatedAt ?? null,
  };
}

export type FulfilmentItemView = ReturnType<typeof itemView>;

export function tripFulfilmentView(viewer: User, trip: Trip) {
  const showAmounts = isTravelDesk(viewer) || tripAccess(viewer, trip) === "full";
  const records = trip.fulfilment?.items ?? [];
  const legs = currentLegs(trip);
  const items = legs.map(({ leg, index, key }) => itemView(trip, leg, index, records.find((record) => record.legKey === key), showAmounts));
  const keys = new Set(legs.map(({ key }) => key));
  const issued = items.filter((item) => item.status === "issued").length;
  const waitingOnApprover = items.some((item) => item.priceReview?.state === "pending");
  const state = pendingChange(trip) && deskVisible(trip) ? "change-pending" : !deskOpen(trip) ? "not-open" : issued === items.length && items.length > 0 ? "issued" : waitingOnApprover ? "waiting-on-approver" : "to-issue";
  const travellers = [...new Set([trip.ownerId, ...trip.travellerIds])].map((id) => ({ id, name: fullName(userOf(id)) ?? "a colleague", isOwner: id === trip.ownerId }));
  const paidZar = records.filter((record) => keys.has(record.legKey) && record.paid).reduce((sum, record) => sum + record.paid!.amountZar, 0);
  const departureDate = (trip.startDate ?? "").slice(0, 10);
  const gaps = isTravelDesk(viewer) ? identityGaps(trip) : null;
  return {
    tripId: trip.id,
    state,
    /** First travel day (YYYY-MM-DD) and whether it is before today (business calendar). */
    departureDate,
    departed: departureDate < businessToday(),
    /** For the desk only: whose ticketing identity is incomplete (no protected value; details at /travellers). Null for others. */
    identity: gaps ? { complete: gaps.every((g) => g.complete), incompleteCount: gaps.filter((g) => !g.complete).length, travellers: gaps, url: `/api/travel-desk/trips/${encodeURIComponent(trip.id)}/travellers` } : null,
    ownerId: trip.ownerId,
    ownerName: fullName(userOf(trip.ownerId)),
    travellers,
    origin: trip.origin ?? null,
    destination: trip.destination,
    startDate: trip.startDate,
    endDate: trip.endDate,
    stage: trip.stage ?? null,
    status: trip.status,
    approvedTotalZar: showAmounts ? round2(legs.reduce((sum, { leg }) => sum + (leg.amountZar ?? 0), 0)) : null,
    paidTotalZar: showAmounts ? round2(paidZar) : null,
    issuedCount: issued,
    itemCount: items.length,
    items,
    /** Records of legs a carried-out change replaced; kept for the audit, never issued. */
    superseded: showAmounts ? records.filter((record) => !keys.has(record.legKey)).map((record) => ({ legKey: record.legKey, kind: record.kind, supplierReference: record.supplierReference ?? null, status: record.status })) : [],
    completedAt: trip.fulfilment?.completedAt ?? null,
    updatedAt: trip.fulfilment?.updatedAt ?? null,
  };
}

export type TripFulfilmentView = ReturnType<typeof tripFulfilmentView>;

export interface QueueFilter { state?: "to-issue" | "waiting-on-approver" | "issued" | "all"; q?: string; when?: "upcoming" | "departed" | "all" }

/** The desk's queue: booked trips of the organisation, soonest departure first. */
export function deskQueue(desk: User, filter: QueueFilter = {}) {
  const wanted = filter.state ?? "open";
  const q = filter.q?.trim().toLowerCase();
  const rows = db.state.trips
    .filter((trip) => trip.orgId === desk.orgId && deskVisible(trip))
    .map((trip) => tripFulfilmentView(desk, trip))
    .filter((row) => {
      if (wanted === "open" && (row.state === "issued" || row.state === "not-open")) return false;
      if (wanted !== "open" && wanted !== "all" && row.state !== wanted) return false;
      if (filter.when === "upcoming" && row.departed) return false;
      if (filter.when === "departed" && !row.departed) return false;
      if (q && ![row.tripId, row.destination, row.origin ?? "", row.ownerName ?? "", ...row.travellers.map((t) => t.name)].some((text) => text.toLowerCase().includes(q))) return false;
      return true;
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.tripId.localeCompare(b.tripId));
  const views = db.state.trips.filter((trip) => trip.orgId === desk.orgId && deskVisible(trip)).map((trip) => tripFulfilmentView(desk, trip));
  // Counts are of trips not yet departed; departed ones are counted on their own.
  const all = views.filter((view) => !view.departed).map((view) => view.state);
  return {
    trips: rows,
    counts: {
      toIssue: all.filter((state) => state === "to-issue").length,
      waitingOnApprover: all.filter((state) => state === "waiting-on-approver").length,
      changePending: all.filter((state) => state === "change-pending").length,
      issued: all.filter((state) => state === "issued").length,
      departed: views.filter((view) => view.departed).length,
      departedNotIssued: views.filter((view) => view.departed && view.state !== "issued").length,
    },
    tolerance: toleranceFor(desk.orgId),
  };
}

/** Price reviews waiting for this approver. */
export function priceReviewsFor(user: User) {
  const out: Array<{ tripId: string; legKey: string; kind: BookingLeg["kind"]; vendor: string; destination: string; startDate: string; endDate: string; ownerName: string | null; approvedZar: number; paidZar: number; currency: string; amount: number; differenceZar: number; differencePercent: number | null; requestedAt: string; recordedByName: string | null }> = [];
  for (const trip of db.state.trips) {
    if (trip.orgId !== user.orgId || !deskOpen(trip)) continue;
    for (const item of trip.fulfilment?.items ?? []) {
      if (item.priceReview?.state !== "pending" || item.priceReview.approverId !== user.id || !item.paid) continue;
      const leg = currentLegs(trip).find(({ key }) => key === item.legKey);
      if (!leg) continue;
      out.push({
        tripId: trip.id, legKey: item.legKey, kind: item.kind, vendor: leg.leg.vendor, destination: trip.destination, startDate: trip.startDate, endDate: trip.endDate,
        ownerName: fullName(userOf(trip.ownerId)), approvedZar: item.approvedZar, paidZar: item.paid.amountZar, currency: item.paid.currency, amount: item.paid.amount,
        differenceZar: item.differenceZar ?? 0, differencePercent: item.differencePercent ?? null, requestedAt: item.priceReview.requestedAt, recordedByName: fullName(userOf(item.updatedBy)),
      });
    }
  }
  return out.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
}

/* ------------------------------------------------------------------ */
/* Changes (all inside db.tx)                                           */
/* ------------------------------------------------------------------ */

function openItem(trip: Trip, key: string, actor: User): { item: FulfilmentItem; leg: BookingLeg; created: boolean } {
  if (pendingChange(trip)) throw new FulfilmentError("A change to this trip is waiting for a decision; issue tickets after it is decided.", 409, "change_pending");
  if (!deskOpen(trip)) throw new FulfilmentError("This trip is not booked yet, or was cancelled; there is nothing to issue.", 409, "not_booked");
  const found = currentLegs(trip).find((candidate) => candidate.key === key);
  if (!found) throw new FulfilmentError("That booking is not part of the trip any more.", 404, "item_not_found");
  trip.fulfilment ??= { items: [], updatedAt: nowIso() };
  let item = trip.fulfilment.items.find((record) => record.legKey === key);
  const created = !item;
  if (!item) {
    item = { legKey: key, kind: found.leg.kind, approvedZar: found.leg.amountZar, status: "open", updatedAt: nowIso(), updatedBy: actor.id };
    trip.fulfilment.items.push(item);
  }
  return { item, leg: found.leg, created };
}

const audit = (actor: User, trip: Trip, action: string, payload: Record<string, unknown>) =>
  appendAudit({ orgId: trip.orgId, actorId: actor.id, actorKind: "human", action, subjectKind: "trip", subjectId: trip.id, payload: { ...payload, businessAt: businessNowIso() } });

function text(value: unknown, field: string, words: string, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new FulfilmentError(`The ${words} must be text of at most ${max} characters.`, 400, undefined, field);
  return value.trim();
}

export interface RecordInput {
  supplier?: unknown;
  supplierReference?: unknown;
  /** Price paid in its own currency; with paidCurrency. */
  paidAmount?: unknown;
  paidCurrency?: unknown;
  /** Rand charged, when known (card statement); otherwise from the reference rate table. */
  paidAmountZar?: unknown;
  /** Day it was paid; default today. */
  paidOn?: unknown;
  note?: unknown;
  /** The item's updatedAt the desk last saw; a different one is a 409. */
  updatedAt?: unknown;
}
export const RECORD_KEYS = ["supplier", "supplierReference", "paidAmount", "paidCurrency", "paidAmountZar", "paidOn", "note", "updatedAt"] as const;

/**
 * Records what was issued for one leg. Returns the file key a new document
 * replaced (delete it after commit). A new price restarts the price check.
 */
export function recordItem(desk: User, trip: Trip, key: string, input: RecordInput, file: NonNullable<FulfilmentItem["file"]> | null): { replacedKey: string | null } {
  if (!isTravelDesk(desk) || desk.orgId !== trip.orgId) throw new FulfilmentError("Only the travel desk records tickets.", 403);
  const { item, leg, created } = openItem(trip, key, desk);
  if (item.status === "issued") throw new FulfilmentError("This booking is already issued. Reopen it to change it.", 409, "item_issued");
  // Lost-update guard: the record's updatedAt as the desk last saw it (null: there was no record yet).
  if (input.updatedAt !== undefined && (created ? input.updatedAt !== null : input.updatedAt !== item.updatedAt)) {
    throw new FulfilmentError("Someone else changed this booking's record; reload and try again.", 409, "item_changed", undefined, { current: created ? null : itemView(trip, leg, trip.bookings.indexOf(leg), item, true) });
  }
  const changed: string[] = [];
  const supplier = text(input.supplier, "supplier", "supplier", 120);
  if (supplier !== undefined) { if (supplier === null) delete item.supplier; else item.supplier = supplier; changed.push("supplier"); }
  const reference = text(input.supplierReference, "supplierReference", "supplier's reference", 60);
  if (reference !== undefined) { if (reference === null) delete item.supplierReference; else item.supplierReference = reference; changed.push("supplierReference"); }
  const note = text(input.note, "note", "note", 500);
  if (note !== undefined) { if (note === null) delete item.note; else item.note = note; changed.push("note"); }

  const priceGiven = input.paidAmount !== undefined || input.paidCurrency !== undefined || input.paidAmountZar !== undefined || input.paidOn !== undefined;
  let review: "none" | "requested" | "cleared" = "none";
  if (priceGiven) {
    const amount = input.paidAmount ?? item.paid?.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) throw new FulfilmentError("The price paid must be a positive amount.", 400, undefined, "paidAmount");
    const currency = input.paidCurrency ?? item.paid?.currency ?? "ZAR";
    if (typeof currency !== "string" || !CURRENCIES.includes(currency as (typeof CURRENCIES)[number])) throw new FulfilmentError(`The currency must be one of ${CURRENCIES.join(", ")}.`, 400, undefined, "paidCurrency");
    const paidOn = input.paidOn ?? businessToday();
    if (typeof paidOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(`${paidOn}T00:00:00Z`))) throw new FulfilmentError("The day it was paid must be a date.", 400, undefined, "paidOn");
    const typed = input.paidAmountZar;
    if (typed !== undefined && typed !== null && (typeof typed !== "number" || !Number.isFinite(typed) || typed <= 0)) throw new FulfilmentError("The rand amount must be a positive amount.", 400, undefined, "paidAmountZar");
    let paid: NonNullable<FulfilmentItem["paid"]>;
    if (currency === "ZAR") paid = { amount: round2(amount), currency, amountZar: round2(amount), paidOn };
    else {
      const converted = convert(trip.orgId, currency, paidOn, amount, typed as number | null | undefined);
      if ("missing" in converted) throw new FulfilmentError(`There is no reference rate for ${currency} on or shortly before ${dayText(paidOn)}. Type the rand amount that was charged.`, 400, "rate_missing", "paidAmountZar");
      paid = { amount: round2(amount), currency, amountZar: converted.amountZar, paidOn, fx: converted.fx };
    }
    const priceChanged = !item.paid || item.paid.amountZar !== paid.amountZar;
    item.paid = paid;
    item.differenceZar = round2(paid.amountZar - item.approvedZar);
    item.differencePercent = item.approvedZar > 0 ? round2((item.differenceZar / item.approvedZar) * 100) : null;
    changed.push("paid");
    if (overTolerance(trip.orgId, item.approvedZar, paid.amountZar)) {
      if (priceChanged || !item.priceReview || item.priceReview.amountZar !== paid.amountZar) {
        const approverId = priceApproverFor(trip, desk.id);
        if (!approverId) throw new FulfilmentError("Nobody can decide this price: every approver, the owner's manager and every administrator travels on this trip, asked for it or recorded the price. Record a price within the tolerance, or ask an administrator to add an approver.", 409, "no_approver");
        item.priceReview = { state: "pending", approverId, requestedAt: businessNowIso(), amountZar: paid.amountZar };
        review = "requested";
      }
    } else if (item.priceReview) {
      delete item.priceReview;
      review = "cleared";
    }
  }

  let replacedKey: string | null = null;
  if (file) {
    replacedKey = item.file?.key ?? null;
    item.file = file;
    changed.push("file");
  }
  if (!changed.length) throw new FulfilmentError("Send at least one of the supplier, its reference, the price paid, a note or the document.", 400, "nothing_to_record");
  item.updatedAt = nowIso();
  item.updatedBy = desk.id;
  trip.fulfilment!.updatedAt = item.updatedAt;
  trip.updatedAt = item.updatedAt;
  const entry = audit(desk, trip, "travel-desk:item:record", {
    legKey: key, kind: item.kind, changed,
    ...(item.supplierReference ? { supplierReference: item.supplierReference } : {}),
    ...(changed.includes("paid") && item.paid ? { paid: { amount: item.paid.amount, currency: item.paid.currency, amountZar: item.paid.amountZar, fxSource: item.paid.fx?.source ?? null }, approvedZar: item.approvedZar, differenceZar: item.differenceZar } : {}),
    ...(file ? { file: { sha256: file.sha256, size: file.size, contentType: file.contentType } } : {}),
    priceReview: review,
  });
  if (review === "requested") {
    const recorder = fullName(desk) ?? "The travel desk";
    queuePersonEmail({
      orgId: trip.orgId, entry, recipientId: item.priceReview!.approverId, kind: "price-review", tripId: trip.id, at: new Date(),
      subject: `Price check: ${KIND_WORDS[item.kind]} for the trip to ${trip.destination} on ${dayText(trip.startDate)}`,
      paragraphs: [
        `${recorder} of the travel desk paid ${randText(item.paid!.amountZar)} for the ${KIND_WORDS[item.kind]}${supplierText(leg.vendor)} on the trip to ${trip.destination}, ${dayText(trip.startDate)} to ${dayText(trip.endDate)}, for ${travellersText(trip)}.`,
        `You approved ${randText(item.approvedZar)}, so this is ${randText(item.differenceZar!)} more${item.differencePercent !== null ? ` (${item.differencePercent} %)` : ""}.`,
        "It is not issued until you approve or decline the new price. Sign in to Safiri to decide; decisions are never made from this e-mail.",
      ],
      link: tripPage(trip.id),
    });
  }
  return { replacedKey };
}

/** The approver approves or declines a price above tolerance. */
export function decidePrice(approver: User, trip: Trip, key: string, decision: unknown, note: unknown) {
  if (decision !== "approve" && decision !== "decline") throw new FulfilmentError('The decision must be "approve" or "decline".', 400, undefined, "decision");
  const { item } = openItem(trip, key, approver);
  const review = item.priceReview;
  if (!review || review.state !== "pending") throw new FulfilmentError("There is no price waiting for a decision on this booking.", 409, "no_review");
  if (review.approverId !== approver.id) throw new FulfilmentError("This price waits for another approver.", 403);
  if (item.updatedBy === approver.id) throw new FulfilmentError("You recorded this price yourself; someone else must decide it.", 403, "own_price");
  const words = text(note, "note", "note", 500);
  if (decision === "decline" && !words) throw new FulfilmentError("Say why the price is declined; the travel desk reads it.", 400, "note_required", "note");
  review.state = decision === "approve" ? "approved" : "declined";
  review.decidedAt = businessNowIso();
  review.decidedBy = approver.id;
  if (words) review.note = words;
  item.updatedAt = nowIso();
  trip.fulfilment!.updatedAt = item.updatedAt;
  const entry = audit(approver, trip, `travel-desk:price:${review.state}`, { legKey: key, amountZar: review.amountZar, approvedZar: item.approvedZar, ...(words ? { note: words } : {}) });
  if (review.state === "declined") {
    queuePersonEmail({
      orgId: trip.orgId, entry, recipientId: item.updatedBy, kind: "price-review-result", tripId: trip.id, at: new Date(),
      subject: `Price declined: ${KIND_WORDS[item.kind]} for the trip to ${trip.destination} on ${dayText(trip.startDate)}`,
      paragraphs: [
        `${fullName(approver)} declined the ${randText(review.amountZar)} you recorded for the ${KIND_WORDS[item.kind]}${supplierText(currentLegs(trip).find((entry) => entry.key === key)?.leg.vendor)} on the trip to ${trip.destination} for ${travellersText(trip)}.`,
        `Their reason: "${words}"`,
        "Record another price or option before issuing it.",
      ],
      link: tripPage(trip.id),
    });
  }
}

/** Marks one leg issued; when every current leg is issued, the travellers are told. */
export function issueItem(desk: User, trip: Trip, key: string): { completed: boolean } {
  if (!isTravelDesk(desk) || desk.orgId !== trip.orgId) throw new FulfilmentError("Only the travel desk issues tickets.", 403);
  const { item, leg } = openItem(trip, key, desk);
  if (item.status === "issued") throw new FulfilmentError("This booking is already issued.", 409, "item_issued");
  const missing = missingFor(item, leg.kind);
  if (missing.length) throw new FulfilmentError(`Before it can be issued this booking needs ${missing.join(", ")}.`, 409, item.priceReview?.state === "pending" ? "price_review_pending" : item.priceReview?.state === "declined" ? "price_declined" : "incomplete", undefined, { missing });
  item.status = "issued";
  item.issuedAt = businessNowIso();
  item.issuedBy = desk.id;
  item.updatedAt = nowIso();
  item.updatedBy = desk.id;
  trip.fulfilment!.updatedAt = item.updatedAt;
  trip.updatedAt = item.updatedAt;
  audit(desk, trip, "travel-desk:item:issued", { legKey: key, kind: item.kind, supplierReference: item.supplierReference, amountZar: item.paid!.amountZar, differenceZar: item.differenceZar ?? 0, priceReview: item.priceReview?.state ?? null });
  const legs = currentLegs(trip);
  const done = legs.every(({ key: other }) => trip.fulfilment!.items.find((record) => record.legKey === other)?.status === "issued");
  if (!done || trip.fulfilment!.completedAt) return { completed: false };
  trip.fulfilment!.completedAt = businessNowIso();
  const entry = audit(desk, trip, "travel-desk:trip:issued", { items: legs.length });
  const who = [...new Set([trip.ownerId, ...trip.travellerIds])];
  for (const recipientId of who) {
    queuePersonEmail({
      orgId: trip.orgId, entry, recipientId, kind: "tickets-issued", tripId: trip.id, at: new Date(),
      subject: trip.travellerIds.includes(recipientId) || !trip.travellerIds.length ? `Your tickets for ${trip.destination} are ready` : `Tickets for the trip to ${trip.destination} are ready (${travellersText(trip)})`,
      paragraphs: [
        `The travel desk has issued everything for the trip to ${trip.destination}, ${dayText(trip.startDate)} to ${dayText(trip.endDate)}, for ${travellersText(trip)}.`,
        legs.map(({ leg: booked, key: k }) => {
          const record = trip.fulfilment!.items.find((candidate) => candidate.legKey === k)!;
          const supplier = record.supplier?.trim() || booked.vendor?.trim();
          return `• ${KIND_WORDS[booked.kind][0].toUpperCase()}${KIND_WORDS[booked.kind].slice(1)}${supplier ? ` · ${supplier}` : ""}: reference ${record.supplierReference}${record.file ? " (document in Safiri)" : ""}`;
        }).join("\n"),
        legs.some(({ key: k }) => trip.fulfilment!.items.find((candidate) => candidate.legKey === k)?.file) ? "Sign in to Safiri to download the e-tickets and vouchers." : "Sign in to Safiri to see the trip.",
      ],
      link: tripPage(trip.id),
    });
  }
  return { completed: true };
}

/** Takes an issued leg back to open (a wrong reference, a replaced ticket). Needs a reason. */
export function reopenItem(desk: User, trip: Trip, key: string, reason: unknown) {
  if (!isTravelDesk(desk) || desk.orgId !== trip.orgId) throw new FulfilmentError("Only the travel desk reopens tickets.", 403);
  const { item } = openItem(trip, key, desk);
  if (item.status !== "issued") throw new FulfilmentError("This booking is not issued.", 409, "item_open");
  const words = text(reason, "reason", "reason", 500);
  if (!words || words.length < 5) throw new FulfilmentError("Say why the booking is reopened.", 400, "reason_required", "reason");
  item.status = "open";
  delete item.issuedAt;
  delete item.issuedBy;
  item.updatedAt = nowIso();
  item.updatedBy = desk.id;
  delete trip.fulfilment!.completedAt;
  trip.fulfilment!.updatedAt = item.updatedAt;
  audit(desk, trip, "travel-desk:item:reopened", { legKey: key, reason: words });
}

/** The document of one item, for whoever may see the trip's fulfilment. */
export function itemFile(viewer: User, trip: Trip, key: string): NonNullable<FulfilmentItem["file"]> | null {
  if (!canSeeFulfilment(viewer, trip) && !holdsGrantFrom(viewer, trip.ownerId)) return null;
  return trip.fulfilment?.items.find((record) => record.legKey === key)?.file ?? null;
}
