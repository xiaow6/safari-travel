/**
 * Traveller profiles: the only module that reads or writes User.profile.
 *
 * Protected fields (document number, date of birth, emergency contact) are
 * stored as AES-256-GCM envelopes (crypto.ts) and leave this module in clear
 * only in ownerProfileView() (to the person themself) and
 * bookingIdentityFor() (to a booking integration, audited). Everyone else
 * gets presence flags and a masked document number.
 *
 * Audit trail (subjectKind "user", payloads name fields, never values):
 *   profile:update            every write, by anyone
 *   profile:erase-protected   erasure of the protected fields
 *   profile:read              every read of protected fields by someone other
 *                             than the person (admin view, booking identity)
 *
 * In SAFIRI_AUTH_MODE=required protected values are stored only after the
 * person accepted the current PROFILE_NOTICE version, and only with a
 * configured SAFIRI_DATA_KEY.
 */
import { appendAudit, db } from "../db/store";
import type { MealPreference, PassportFields, SeatPreference, TravelDocumentType, TravellerProfile, Trip, User } from "../db/schema";
import { getAuthMode } from "../server/config";
import { DataKeyMissingError, DecryptError, currentDataKey, dataKeyStatus, decryptField, encryptField } from "./crypto";
import { PROFILE_NOTICE } from "./notice";

export { PROFILE_NOTICE } from "./notice";
export { DataKeyMissingError, dataKeyStatus } from "./crypto";

export const PROTECTED_FIELDS = ["document.number", "dateOfBirth", "emergencyContact"] as const;
const DOCUMENT_TYPES: readonly TravelDocumentType[] = ["passport", "national-id"];
const SEATS: readonly SeatPreference[] = ["window", "aisle", "no-preference"];
const MEALS: readonly MealPreference[] = ["none", "vegetarian", "vegan", "halal", "kosher", "gluten-free", "diabetic", "other"];
const PATCH_KEYS = ["legalName", "document", "dateOfBirth", "nationality", "mobile", "emergencyContact", "seatPreference", "mealPreference", "frequentFlyer", "acceptNotice"] as const;

export class ProfileError extends Error {
  constructor(message: string, readonly status: 400 | 409 | 503, readonly code: string, readonly field?: string) {
    super(message);
    this.name = "ProfileError";
  }
}

/* ---------------- validation ---------------------------------------- */

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const bad = (field: string, message: string) => new ProfileError(message, 400, "invalid_field", field);

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || CONTROL.test(value)) throw bad(field, `${field} must be 1–${max} printable characters.`);
  return value.trim();
}

function isoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad(field, `${field} must be a date (YYYY-MM-DD).`);
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw bad(field, `${field} is not a real date.`);
  return value;
}

function country(value: unknown, field: string): string {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(code)) throw bad(field, `${field} must be a three-letter ISO country code, e.g. ZAF.`);
  return code;
}

function phone(value: unknown, field: string): string {
  const number = typeof value === "string" ? value.replace(/[\s()-]/g, "") : "";
  if (!/^\+[1-9]\d{6,14}$/.test(number)) throw bad(field, `${field} must be an international number, e.g. +27821234567.`);
  return number;
}

function documentNumber(value: unknown): string {
  const number = typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : "";
  if (!/^[A-Z0-9-]{5,20}$/.test(number)) throw bad("document.number", "document.number must be 5–20 letters, digits or hyphens.");
  return number;
}

function plainObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad(field, `${field} must be an object.`);
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[], field: string) {
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra) throw bad(field, `Unknown field: ${field}.${extra}.`);
}

/** A validated change set: undefined = unchanged, null = clear. */
export interface ProfilePatch {
  legalName?: { givenNames: string; surname: string } | null;
  document?: { type: TravelDocumentType; country: string; expiresOn: string; number?: string } | null;
  dateOfBirth?: string | null;
  nationality?: string | null;
  mobile?: string | null;
  emergencyContact?: { name: string; relationship: string; phone: string } | null;
  seatPreference?: SeatPreference | null;
  mealPreference?: MealPreference | null;
  frequentFlyer?: Array<{ airline: string; number: string }> | null;
  acceptNotice?: string;
}

export function parseProfilePatch(body: Record<string, unknown>): ProfilePatch {
  onlyKeys(body, PATCH_KEYS, "profile");
  const patch: ProfilePatch = {};
  const nullable = <T>(key: string, parse: (value: unknown) => T): T | null | undefined =>
    body[key] === undefined ? undefined : body[key] === null ? null : parse(body[key]);

  patch.legalName = nullable("legalName", (value) => {
    const name = plainObject(value, "legalName");
    onlyKeys(name, ["givenNames", "surname"], "legalName");
    return { givenNames: text(name.givenNames, "legalName.givenNames", 100), surname: text(name.surname, "legalName.surname", 100) };
  });
  patch.document = nullable("document", (value) => {
    const doc = plainObject(value, "document");
    onlyKeys(doc, ["type", "country", "expiresOn", "number"], "document");
    if (!DOCUMENT_TYPES.includes(doc.type as TravelDocumentType)) throw bad("document.type", `document.type must be ${DOCUMENT_TYPES.join(" or ")}.`);
    return {
      type: doc.type as TravelDocumentType,
      country: country(doc.country, "document.country"),
      expiresOn: isoDate(doc.expiresOn, "document.expiresOn"),
      ...(doc.number === undefined ? {} : { number: documentNumber(doc.number) }),
    };
  });
  patch.dateOfBirth = nullable("dateOfBirth", (value) => {
    const date = isoDate(value, "dateOfBirth");
    if (date < "1900-01-01" || date > new Date().toISOString().slice(0, 10)) throw bad("dateOfBirth", "dateOfBirth must be in the past.");
    return date;
  });
  patch.nationality = nullable("nationality", (value) => country(value, "nationality"));
  patch.mobile = nullable("mobile", (value) => phone(value, "mobile"));
  patch.emergencyContact = nullable("emergencyContact", (value) => {
    const contact = plainObject(value, "emergencyContact");
    onlyKeys(contact, ["name", "relationship", "phone"], "emergencyContact");
    return {
      name: text(contact.name, "emergencyContact.name", 100),
      relationship: text(contact.relationship, "emergencyContact.relationship", 50),
      phone: phone(contact.phone, "emergencyContact.phone"),
    };
  });
  patch.seatPreference = nullable("seatPreference", (value) => {
    if (!SEATS.includes(value as SeatPreference)) throw bad("seatPreference", `seatPreference must be one of ${SEATS.join(", ")}.`);
    return value as SeatPreference;
  });
  patch.mealPreference = nullable("mealPreference", (value) => {
    if (!MEALS.includes(value as MealPreference)) throw bad("mealPreference", `mealPreference must be one of ${MEALS.join(", ")}.`);
    return value as MealPreference;
  });
  patch.frequentFlyer = nullable("frequentFlyer", (value) => {
    if (!Array.isArray(value) || value.length > 20) throw bad("frequentFlyer", "frequentFlyer must be a list of at most 20 memberships.");
    const list = value.map((item, index) => {
      const entry = plainObject(item, `frequentFlyer[${index}]`);
      onlyKeys(entry, ["airline", "number"], `frequentFlyer[${index}]`);
      const airline = typeof entry.airline === "string" ? entry.airline.trim().toUpperCase() : "";
      if (!/^[A-Z0-9]{2}$/.test(airline)) throw bad("frequentFlyer", "frequentFlyer airline must be a two-character IATA code, e.g. SA.");
      const number = typeof entry.number === "string" ? entry.number.replace(/\s+/g, "").toUpperCase() : "";
      if (!/^[A-Z0-9]{3,20}$/.test(number)) throw bad("frequentFlyer", "frequentFlyer number must be 3–20 letters or digits.");
      return { airline, number };
    });
    if (new Set(list.map((entry) => entry.airline)).size !== list.length) throw bad("frequentFlyer", "One membership per airline.");
    return list;
  });
  if (body.acceptNotice !== undefined) {
    if (body.acceptNotice !== PROFILE_NOTICE.version) {
      throw new ProfileError(`acceptNotice must be the current notice version ${PROFILE_NOTICE.version}.`, 400, "notice_version_mismatch", "acceptNotice");
    }
    patch.acceptNotice = PROFILE_NOTICE.version;
  }
  for (const key of Object.keys(patch) as Array<keyof ProfilePatch>) if (patch[key] === undefined) delete patch[key];
  return patch;
}

/* ---------------- consent and helpers -------------------------------- */

export const consentEnforced = () => getAuthMode() === "required";

export function consentCurrent(profile: TravellerProfile | undefined): boolean {
  return Boolean(profile?.consent && !profile.consent.withdrawnAt && profile.consent.noticeVersion === PROFILE_NOTICE.version);
}

export const maskDocumentNumber = (last4: string) => `•••• ${last4}`;

function audit(actorId: string, actorKind: "human" | "system", subject: User, action: string, payload: Record<string, unknown>) {
  appendAudit({ orgId: subject.orgId, actorId, actorKind, action, subjectKind: "user", subjectId: subject.id, payload });
}

function tryDecrypt(user: User, field: string, envelope: string | undefined, unreadable: string[]): string | null {
  if (!envelope) return null;
  try {
    return decryptField(user.id, field, envelope);
  } catch (error) {
    if (!(error instanceof DecryptError)) throw error;
    unreadable.push(field);
    return null;
  }
}

/* ---------------- completeness and views ----------------------------- */

export type MissingItem = "legal-name" | "travel-document" | "document-expired" | "date-of-birth" | "nationality";

/** What a booking still needs from this person. `validThrough`: last travel day (YYYY-MM-DD). */
export function profileGaps(user: User, validThrough?: string): MissingItem[] {
  const profile = user.profile ?? {};
  const missing: MissingItem[] = [];
  if (!profile.legalGivenNames || !profile.legalSurname) missing.push("legal-name");
  if (!profile.document) missing.push("travel-document");
  else {
    const through = validThrough ?? new Date().toISOString().slice(0, 10);
    if (profile.document.expiresOn < through) missing.push("document-expired");
  }
  if (!profile.dateOfBirthEnc) missing.push("date-of-birth");
  if (!profile.nationality) missing.push("nationality");
  return missing;
}

/** The person's own profile, protected fields in clear. Owners only: no audit (their own data). */
export function ownerProfileView(user: User) {
  const profile = user.profile ?? {};
  const unreadable: string[] = [];
  const number = tryDecrypt(user, "document.number", profile.document?.numberEnc, unreadable);
  const dateOfBirth = tryDecrypt(user, "dateOfBirth", profile.dateOfBirthEnc, unreadable);
  const contact = tryDecrypt(user, "emergencyContact", profile.emergencyContactEnc, unreadable);
  const missing = profileGaps(user);
  return {
    userId: user.id,
    legalName: profile.legalGivenNames && profile.legalSurname ? { givenNames: profile.legalGivenNames, surname: profile.legalSurname } : null,
    document: profile.document
      ? { type: profile.document.type, country: profile.document.country, expiresOn: profile.document.expiresOn, number, numberMasked: maskDocumentNumber(profile.document.numberLast4) }
      : null,
    dateOfBirth,
    nationality: profile.nationality ?? null,
    mobile: profile.mobile ?? null,
    emergencyContact: contact ? JSON.parse(contact) as { name: string; relationship: string; phone: string } : null,
    seatPreference: profile.seatPreference ?? null,
    mealPreference: profile.mealPreference ?? null,
    frequentFlyer: profile.frequentFlyer ?? [],
    consent: profile.consent ? { ...profile.consent, current: consentCurrent(profile) } : null,
    complete: missing.length === 0,
    missing,
    /** Protected fields that exist but cannot be decrypted with the configured keys. */
    unreadable,
    updatedAt: profile.updatedAt ?? null,
  };
}

/**
 * Someone else's view (an administrator of the same organisation): presence,
 * completeness and the masked number; no protected value is decrypted. The
 * read is audited because it reveals the masked number and which protected
 * fields exist. Call inside db.tx.
 */
export function adminProfileView(reader: User, user: User) {
  const profile = user.profile ?? {};
  const missing = profileGaps(user);
  audit(reader.id, "human", user, "profile:read", {
    purpose: "admin-completeness",
    fields: [...(profile.document ? ["document.number:masked"] : []), "dateOfBirth:presence", "emergencyContact:presence"],
  });
  return {
    userId: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    complete: missing.length === 0,
    missing,
    document: profile.document
      ? { type: profile.document.type, country: profile.document.country, expiresOn: profile.document.expiresOn, numberMasked: maskDocumentNumber(profile.document.numberLast4) }
      : null,
    hasDateOfBirth: Boolean(profile.dateOfBirthEnc),
    hasEmergencyContact: Boolean(profile.emergencyContactEnc),
    hasMobile: Boolean(profile.mobile),
    frequentFlyerAirlines: (profile.frequentFlyer ?? []).map((entry) => entry.airline),
    consent: profile.consent ? { noticeVersion: profile.consent.noticeVersion, acceptedAt: profile.consent.acceptedAt, current: consentCurrent(profile) } : null,
    updatedAt: profile.updatedAt ?? null,
  };
}

/* ---------------- writes ---------------------------------------------- */

/**
 * Apply a validated patch to `subject`'s profile on behalf of `actor` (the
 * person themself, or the collection link they hold). Call inside db.tx.
 * Throws ProfileError: consent_required (409), data_key_missing (503).
 */
export function applyProfilePatch(actorId: string, subject: User, patch: ProfilePatch, via: "profile" | "collection-link" = "profile"): { changed: string[] } {
  const profile: TravellerProfile = structuredClone(subject.profile ?? {});
  const now = new Date().toISOString();
  const storesProtected = Boolean((patch.document && patch.document.number) || patch.dateOfBirth || patch.emergencyContact);

  if (patch.acceptNotice) profile.consent = { noticeVersion: patch.acceptNotice, acceptedAt: now };
  if (storesProtected) {
    if (consentEnforced() && !consentCurrent(profile)) {
      throw new ProfileError(`Accept the privacy notice (version ${PROFILE_NOTICE.version}) before saving document, date-of-birth or emergency-contact details.`, 409, "consent_required", "acceptNotice");
    }
    if (!currentDataKey()) {
      const missing = new DataKeyMissingError();
      throw new ProfileError(missing.message, 503, missing.code);
    }
  }

  const changed: string[] = [];
  if (patch.legalName !== undefined) {
    profile.legalGivenNames = patch.legalName?.givenNames;
    profile.legalSurname = patch.legalName?.surname;
    changed.push("legalName");
  }
  if (patch.document !== undefined) {
    if (patch.document === null) {
      delete profile.document;
      changed.push("document", "document.number");
    } else if (patch.document.number) {
      profile.document = {
        type: patch.document.type, country: patch.document.country, expiresOn: patch.document.expiresOn,
        numberEnc: encryptField(subject.id, "document.number", patch.document.number),
        numberLast4: patch.document.number.replace(/-/g, "").slice(-4),
      };
      changed.push("document", "document.number");
    } else {
      if (!profile.document) throw bad("document.number", "document.number is required for a new travel document.");
      profile.document = { ...profile.document, type: patch.document.type, country: patch.document.country, expiresOn: patch.document.expiresOn };
      changed.push("document");
    }
  }
  if (patch.dateOfBirth !== undefined) {
    if (patch.dateOfBirth === null) delete profile.dateOfBirthEnc;
    else profile.dateOfBirthEnc = encryptField(subject.id, "dateOfBirth", patch.dateOfBirth);
    changed.push("dateOfBirth");
  }
  if (patch.emergencyContact !== undefined) {
    if (patch.emergencyContact === null) delete profile.emergencyContactEnc;
    else profile.emergencyContactEnc = encryptField(subject.id, "emergencyContact", JSON.stringify(patch.emergencyContact));
    changed.push("emergencyContact");
  }
  for (const key of ["nationality", "mobile", "seatPreference", "mealPreference", "frequentFlyer"] as const) {
    if (patch[key] === undefined) continue;
    if (patch[key] === null) delete profile[key];
    else (profile as Record<string, unknown>)[key] = patch[key];
    changed.push(key);
  }

  if (!changed.length && !patch.acceptNotice) return { changed };
  profile.updatedAt = now;
  subject.profile = profile;
  syncPassportMarker(subject);
  audit(actorId, "human", subject, "profile:update", {
    via,
    fields: changed,
    protectedFields: changed.filter((field) => (PROTECTED_FIELDS as readonly string[]).includes(field)),
    ...(patch.acceptNotice ? { noticeAccepted: patch.acceptNotice } : {}),
  });
  return { changed };
}

/**
 * The person erases their protected fields (document, date of birth,
 * emergency contact) and withdraws consent; collected copies on collection
 * links are cleared too. Call inside db.tx.
 */
export function eraseProtectedFields(actorId: string, subject: User): { erased: string[] } {
  const profile: TravellerProfile = structuredClone(subject.profile ?? {});
  const erased = [
    ...(profile.document ? ["document", "document.number"] : []),
    ...(profile.dateOfBirthEnc ? ["dateOfBirth"] : []),
    ...(profile.emergencyContactEnc ? ["emergencyContact"] : []),
  ];
  delete profile.document;
  delete profile.dateOfBirthEnc;
  delete profile.emergencyContactEnc;
  const now = new Date().toISOString();
  if (profile.consent && !profile.consent.withdrawnAt) profile.consent = { ...profile.consent, withdrawnAt: now };
  profile.protectedErasedAt = now;
  profile.updatedAt = now;
  subject.profile = profile;
  delete subject.passportEnc;
  let collectionCopies = 0;
  for (const session of db.state.collectionSessions) {
    if (session.travellerId !== subject.id || (!session.extracted && !session.extractedEnc)) continue;
    if (session.extracted) {
      const { passportNumber: _number, dateOfBirth: _dob, sex: _sex, ...rest } = session.extracted;
      session.extracted = rest;
    }
    // An unconfirmed scan is dropped whole; the link starts again.
    if (session.extractedEnc) {
      delete session.extractedEnc;
      if (session.status === "review") session.status = "pending";
    }
    collectionCopies += 1;
  }
  audit(actorId, "human", subject, "profile:erase-protected", { fields: erased, consentWithdrawn: true, collectionCopiesCleared: collectionCopies });
  return { erased };
}

/** Legacy "has a passport on file" marker read by trip and collection views. */
function syncPassportMarker(user: User) {
  if (user.profile?.document) user.passportEnc = user.profile.document.numberEnc;
  else delete user.passportEnc;
}

/* ---------------- collection link write-back -------------------------- */

/**
 * A traveller confirmed the fields on their own collection link: write them
 * to their profile. Only for an active person of the trip's organisation.
 * Call inside db.tx. Returns false when the link is not tied to such a user.
 */
export function writeBackFromCollection(trip: Trip, traveller: User, fields: PassportFields, acceptNotice: unknown): boolean {
  if (traveller.orgId !== trip.orgId || traveller.deactivatedAt) return false;
  const body: Record<string, unknown> = {};
  if (fields.givenNames && fields.surname) body.legalName = { givenNames: fields.givenNames, surname: fields.surname };
  if (fields.passportNumber && fields.expiryDate) {
    // A passport's issuing state is its holder's nationality in the MRZ we read.
    body.document = { type: "passport", country: fields.nationality, expiresOn: fields.expiryDate, number: fields.passportNumber };
  }
  if (fields.dateOfBirth) body.dateOfBirth = fields.dateOfBirth;
  if (fields.nationality) body.nationality = fields.nationality;
  if (acceptNotice !== undefined) body.acceptNotice = acceptNotice;
  applyProfilePatch(traveller.id, traveller, parseProfilePatch(body), "collection-link");
  return true;
}

/* ---------------- use by the booking pipeline ------------------------- */

export interface TravellerReadiness {
  travellerId: string;
  name: string;
  ready: boolean;
  missing: MissingItem[];
  seatPreference: SeatPreference | null;
  mealPreference: MealPreference | null;
  frequentFlyer: Array<{ airline: string; number: string }>;
}

/**
 * The narrow view the pipeline may use: who is ready to be booked and what
 * each traveller still owes. No protected value, no raw profile. The travel
 * document must be valid through the trip's last day.
 */
export function travellersReadyForBooking(trip: Trip): { ready: boolean; travellers: TravellerReadiness[] } {
  const validThrough = (trip.endDate || trip.startDate || "").slice(0, 10) || undefined;
  const travellers = trip.travellerIds.map((id): TravellerReadiness => {
    const user = db.state.users.find((candidate) => candidate.id === id && candidate.orgId === trip.orgId);
    if (!user) return { travellerId: id, name: id, ready: false, missing: ["legal-name", "travel-document", "date-of-birth", "nationality"], seatPreference: null, mealPreference: null, frequentFlyer: [] };
    const missing = profileGaps(user, validThrough);
    const profile = user.profile ?? {};
    return {
      travellerId: id,
      name: profile.legalGivenNames && profile.legalSurname ? `${profile.legalGivenNames} ${profile.legalSurname}` : `${user.firstName} ${user.lastName}`,
      ready: missing.length === 0,
      missing,
      seatPreference: profile.seatPreference ?? null,
      mealPreference: profile.mealPreference ?? null,
      frequentFlyer: profile.frequentFlyer ?? [],
    };
  });
  return { ready: travellers.every((traveller) => traveller.ready), travellers };
}

/**
 * Document details for one traveller of `trip`, for a real reservation
 * integration only (none exists yet: reservations are simulated). Audited as
 * a read of protected fields. Call inside db.tx.
 */
export function bookingIdentityFor(trip: Trip, travellerId: string, actorId: string, purpose: string) {
  if (!trip.travellerIds.includes(travellerId)) throw new ProfileError("Not a traveller on this trip.", 400, "not_a_traveller");
  const user = db.state.users.find((candidate) => candidate.id === travellerId && candidate.orgId === trip.orgId);
  const profile = user?.profile;
  if (!user || !profile?.document || !profile.dateOfBirthEnc || !profile.legalGivenNames || !profile.legalSurname) {
    throw new ProfileError("This traveller's profile is not complete.", 409, "profile_incomplete");
  }
  audit(actorId, "system", user, "profile:read", { purpose, tripId: trip.id, fields: ["document.number", "dateOfBirth"] });
  return {
    givenNames: profile.legalGivenNames,
    surname: profile.legalSurname,
    nationality: profile.nationality ?? null,
    dateOfBirth: decryptField(user.id, "dateOfBirth", profile.dateOfBirthEnc),
    document: { type: profile.document.type, country: profile.document.country, expiresOn: profile.document.expiresOn, number: decryptField(user.id, "document.number", profile.document.numberEnc) },
  };
}

export const profileDataKey = dataKeyStatus;
