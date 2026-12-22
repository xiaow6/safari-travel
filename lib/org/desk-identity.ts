/**
 * What the travel desk needs to issue a real ticket (round 12, O1).
 *
 * Identities: per traveller, the name as on the travel document, date of
 * birth, document type / number / issuing country / expiry, nationality and
 * stored loyalty numbers. Decrypted only for a person holding the travel-desk
 * permission (User.travelDesk): an administrator without it gets 403, like
 * everyone else, because issuing tickets is the desk's job, and an
 * administrator who needs it grants it to themself (audited) first. Served on
 * its own route (GET /api/travel-desk/trips/{id}/travellers), never inside
 * the trip view that owners and travellers also load, so a page load cannot
 * decrypt anything by accident. Every read is audited per traveller as
 * profile:read { purpose: "travel-desk-ticketing", tripId, fields,
 * documentNumber: "•••• 1234" }: which fields, never their values.
 *
 * Booking details per item (legDetails): route, dates, times, flight
 * numbers, hotel check-in/out, nights and rooms, from what the booking leg
 * recorded; no protected data, so they are part of every trip view.
 */
import type { BookingLeg, Trip, User } from "../db/schema";
import { appendAudit, db } from "../db/store";
import { decryptField, DecryptError, DataKeyMissingError } from "../profile/crypto";
import { maskDocumentNumber, profileGaps, type MissingItem } from "../profile";
import { FulfilmentError } from "./fulfilment";

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const day = (value: unknown) => { const text = str(value); return text && /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null; };
const nightsBetween = (from: string, to: string) => Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000));

export interface FlightSegment { flightNumber: string | null; from: string | null; to: string | null; date: string | null; departs: string | null; arrives: string | null; arrivalDayOffset: number; cabin: string | null }

/** The booking's own details, for issuing. Unknown parts are null. */
export function legDetails(trip: Trip, leg: BookingLeg) {
  const m = leg.metadata ?? {};
  const tripStart = day(trip.startDate);
  const tripEnd = day(trip.endDate);
  if (leg.kind === "flight") {
    const raw = Array.isArray(m.segments) && m.segments.length ? (m.segments as Array<Record<string, unknown>>) : [m];
    const segments: FlightSegment[] = raw.map((segment, i) => ({
      flightNumber: str(segment.flightCode) ?? (raw.length === 1 ? str(leg.reference) : null),
      from: str(segment.from) ?? (i === 0 ? str(trip.origin) : null),
      to: str(segment.to) ?? (i === 0 ? str(trip.destination) : null),
      date: day(segment.date) ?? (i === 0 ? tripStart : null),
      departs: str(segment.depTime) ?? str(segment.dep),
      arrives: str(segment.arrTime),
      arrivalDayOffset: num(segment.arrivalDayOffset) ?? 0,
      cabin: str(segment.cabin) ?? str(m.class) ?? str(m.cabin),
    }));
    const first = segments[0];
    const last = segments[segments.length - 1];
    return {
      kind: "flight" as const,
      route: first.from && last.to ? (segments.length > 1 && last.to === first.from ? `${first.from} ⇄ ${first.to}` : [first.from, ...segments.map((s) => s.to)].join(" → ")) : null,
      date: first.date, departs: first.departs, arrives: first.arrives,
      flightNumber: segments.map((s) => s.flightNumber).filter(Boolean).join(" / ") || null,
      segments, passengers: num(m.pax) ?? trip.travellerIds.length,
      checkIn: null, checkOut: null, nights: null, rooms: null, transfers: null,
    };
  }
  if (leg.kind === "hotel") {
    const checkIn = day(m.checkIn) ?? tripStart;
    const checkOut = day(m.checkOut) ?? tripEnd;
    return {
      kind: "hotel" as const,
      route: str(m.area) ?? str(trip.destination),
      date: checkIn, departs: null, arrives: null, flightNumber: null, segments: [], passengers: num(m.pax) ?? trip.travellerIds.length,
      checkIn, checkOut,
      nights: num(m.nights) ?? (checkIn && checkOut ? nightsBetween(checkIn, checkOut) : null),
      rooms: num(m.rooms) ?? 1,
      transfers: null,
    };
  }
  return {
    kind: leg.kind,
    route: leg.kind === "ground" ? str(trip.destination) : null,
    date: day(m.date) ?? tripStart, departs: str(m.depTime) ?? str(m.dep), arrives: null, flightNumber: null, segments: [],
    passengers: num(m.pax) ?? trip.travellerIds.length,
    checkIn: null, checkOut: null, nights: null, rooms: null,
    transfers: num(m.transfers),
  };
}
export type LegDetails = ReturnType<typeof legDetails>;

/** Holds the travel-desk permission (not merely an administrator). */
export const holdsDeskPermission = (user: User) => !user.deactivatedAt && Boolean(user.travelDesk);

/** What each traveller's identity still lacks for this trip, without decrypting anything. */
export function identityGaps(trip: Trip): Array<{ travellerId: string; name: string; missing: MissingItem[]; complete: boolean }> {
  const validThrough = day(trip.endDate) ?? day(trip.startDate) ?? undefined;
  return trip.travellerIds.map((id) => {
    const user = db.state.users.find((candidate) => candidate.id === id && candidate.orgId === trip.orgId);
    const missing: MissingItem[] = user ? profileGaps(user, validThrough) : ["legal-name", "travel-document", "date-of-birth", "nationality"];
    return { travellerId: id, name: user ? `${user.firstName} ${user.lastName}` : id, missing, complete: missing.length === 0 };
  });
}

const MISSING_WORDS: Record<MissingItem, string> = {
  "legal-name": "the name as on the travel document",
  "travel-document": "a travel document",
  "document-expired": "a document valid until the end of the trip",
  "date-of-birth": "the date of birth",
  nationality: "the nationality",
};

/**
 * The identities to ticket with. Call inside db.tx (it audits). Throws
 * FulfilmentError 403 without the permission, 404 for a trip of another
 * organisation or not a booking, 503 data_key_missing.
 */
export function deskTravellers(reader: User, trip: Trip) {
  if (trip.orgId !== reader.orgId || (trip.pipeline ?? "booking") !== "booking") throw new FulfilmentError("trip not found", 404);
  if (!holdsDeskPermission(reader)) throw new FulfilmentError("Only people with the travel-desk permission see travellers' document details.", 403, "travel_desk_permission");
  const gaps = new Map(identityGaps(trip).map((gap) => [gap.travellerId, gap]));
  const travellers = trip.travellerIds.map((id) => {
    const user = db.state.users.find((candidate) => candidate.id === id && candidate.orgId === trip.orgId);
    const gap = gaps.get(id)!;
    if (!user) return { travellerId: id, name: id, nameOnDocument: null, dateOfBirth: null, document: null, nationality: null, loyalty: [], seatPreference: null, mealPreference: null, incomplete: true, missing: gap.missing, missingWords: gap.missing.map((m) => MISSING_WORDS[m]), unreadable: [] as string[] };
    const profile = user.profile ?? {};
    const unreadable: string[] = [];
    const read = (field: string, envelope: string | undefined) => {
      if (!envelope) return null;
      try { return decryptField(user.id, field, envelope); } catch (error) {
        if (error instanceof DataKeyMissingError) throw new FulfilmentError("The data key that protects document details is not configured on this server.", 503, "data_key_missing");
        if (error instanceof DecryptError) { unreadable.push(field); return null; }
        throw error;
      }
    };
    const number = read("document.number", profile.document?.numberEnc);
    const dateOfBirth = read("dateOfBirth", profile.dateOfBirthEnc);
    const fields = [
      ...(profile.legalGivenNames || profile.legalSurname ? ["legalName"] : []),
      ...(number !== null ? ["document.number"] : []),
      ...(dateOfBirth !== null ? ["dateOfBirth"] : []),
      ...(profile.document ? ["document.type", "document.country", "document.expiresOn"] : []),
      ...(profile.nationality ? ["nationality"] : []),
      ...((profile.frequentFlyer ?? []).length ? ["frequentFlyer"] : []),
    ];
    appendAudit({
      orgId: trip.orgId, actorId: reader.id, actorKind: "human", action: "profile:read", subjectKind: "user", subjectId: user.id,
      payload: { purpose: "travel-desk-ticketing", tripId: trip.id, fields, ...(profile.document ? { documentNumber: maskDocumentNumber(profile.document.numberLast4) } : {}), ...(unreadable.length ? { unreadable } : {}) },
    });
    const missing = [...gap.missing];
    return {
      travellerId: id,
      name: `${user.firstName} ${user.lastName}`,
      nameOnDocument: profile.legalGivenNames && profile.legalSurname ? { givenNames: profile.legalGivenNames, surname: profile.legalSurname } : null,
      dateOfBirth,
      document: profile.document ? {
        type: profile.document.type, number, numberMasked: maskDocumentNumber(profile.document.numberLast4),
        country: profile.document.country, expiresOn: profile.document.expiresOn,
        validForTrip: !missing.includes("document-expired"),
      } : null,
      nationality: profile.nationality ?? null,
      loyalty: (profile.frequentFlyer ?? []).map((entry) => ({ airline: entry.airline, number: entry.number })),
      seatPreference: profile.seatPreference ?? null,
      mealPreference: profile.mealPreference ?? null,
      incomplete: missing.length > 0 || unreadable.length > 0,
      missing,
      missingWords: missing.map((m) => MISSING_WORDS[m]),
      unreadable,
    };
  });
  return { tripId: trip.id, travellers, incomplete: travellers.some((t) => t.incomplete) };
}
