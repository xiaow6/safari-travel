/**
 * Group info collection (PRD §12 Q8).
 *
 * A group trip shares a per-traveller link. The traveller opens it on their
 * phone, photographs their passport, OCR lifts the fields, they confirm. The
 * organizer watches a live progress dashboard.
 *
 * Demo mode always returns labelled, deterministic fields from the traveller
 * profile. The uploaded image is never analysed or sent to a model. Vision
 * OCR requires explicit live mode; an unavailable live service returns an
 * error rather than substituting invented identity fields.
 */

import { createHash, randomBytes } from "node:crypto";
import { appendAudit, db } from "../db/store";
import { getRuntimeMode } from "../server/config";
import { consentCurrent, consentEnforced, maskDocumentNumber, PROFILE_NOTICE, writeBackFromCollection } from "../profile";
import { DataKeyMissingError, DecryptError, decryptField, encryptField } from "../profile/crypto";
import type {
  CollectionSession,
  PassportFields,
  Trip,
  User,
} from "../db/schema";

const VISION_MODEL = process.env.ZHIPU_VISION_MODEL || "glm-4v";
const VISION_BASE =
  process.env.ZHIPU_BASE_URL || "https://open.bigmodel.cn/api/paas/v4/";
const DEMO_OCR_NOTICE =
  "Simulated passport fields for demonstration. The image is not analysed or sent to an external service.";

/** Travellers on a group trip who still owe us a passport scan. */
export function pendingTravellers(trip: Trip): User[] {
  return trip.travellerIds
    .map((id) => db.state.users.find((u) => u.id === id))
    .filter((u): u is User => Boolean(u))
    .filter((u) => !u.passportEnc);
}

/** Idempotently create one open session per traveller missing a passport. */
export function ensureSessions(trip: Trip): CollectionSession[] {
  const now = new Date().toISOString();
  for (const u of trip.travellerIds) {
    const already = db.state.collectionSessions.find(
      (s) => s.tripId === trip.id && s.travellerId === u,
    );
    const user = db.state.users.find((x) => x.id === u);
    if (already || !user) continue;
    // Travellers who already have a passport start "collected" so the
    // dashboard reads X/Y truthfully without forcing a re-scan.
    db.state.collectionSessions.push({
      token: randomBytes(12).toString("hex"),
      tripId: trip.id,
      travellerId: u,
      status: user.passportEnc ? "collected" : "pending",
      createdAt: now,
      updatedAt: now,
    });
  }
  appendAudit({
    orgId: trip.orgId,
    actorId: trip.ownerId,
    actorKind: "human",
    action: "collect:sessions-opened",
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { travellerCount: trip.travellerIds.length },
  });
  return sessionsForTrip(trip.id);
}

/**
 * A scan nobody confirmed is abandoned after this long without activity: its
 * fields are cleared and the link starts again from "pending" on next access.
 */
export const COLLECTION_REVIEW_TTL_MS = 24 * 60 * 60 * 1000;

const abandoned = (session: CollectionSession, now = Date.now()) =>
  (session.status === "review" || session.status === "scanning") &&
  now - Date.parse(session.updatedAt) > COLLECTION_REVIEW_TTL_MS;

/** Organizer view: an abandoned scan reads as pending (nothing is changed here). */
export function sessionsForTrip(tripId: string): CollectionSession[] {
  return db.state.collectionSessions
    .filter((s) => s.tripId === tripId)
    .map((s) => (abandoned(s) ? { ...s, status: "pending" as const, extracted: undefined, extractedEnc: undefined } : s));
}

/**
 * The session for a link. Clears an abandoned scan first (call inside db.tx
 * so the clearing is saved).
 */
export function getSession(token: string): CollectionSession | undefined {
  const session = db.state.collectionSessions.find((s) => s.token === token);
  if (session && abandoned(session)) {
    delete session.extracted;
    delete session.extractedEnc;
    session.status = "pending";
    session.updatedAt = new Date().toISOString();
    const trip = db.state.trips.find((t) => t.id === session.tripId);
    appendAudit({
      orgId: trip?.orgId ?? "",
      actorId: "SYSTEM",
      actorKind: "system",
      action: "collect:expired",
      subjectKind: "trip",
      subjectId: session.tripId,
      payload: { travellerId: session.travellerId },
    });
  }
  return session;
}

/*
 * Between scan and submit the fields are held encrypted (the profile data
 * key, bound to the traveller and this link), never in clear — except the
 * labelled demonstration fixture under demo sign-in, kept for the
 * presentation. With no usable key they are not kept at all: the page has
 * them from the OCR answer and sends them back on submit.
 */
const pendingField = (token: string) => `collect.extracted|${token}`;
const keepClearBeforeSubmit = (simulated: boolean) => simulated && !consentEnforced();

function holdScanned(session: CollectionSession, fields: PassportFields, simulated: boolean): void {
  delete session.extracted;
  delete session.extractedEnc;
  if (keepClearBeforeSubmit(simulated)) {
    session.extracted = fields;
    return;
  }
  try {
    session.extractedEnc = encryptField(session.travellerId, pendingField(session.token), JSON.stringify(fields));
  } catch (error) {
    if (!(error instanceof DataKeyMissingError)) throw error;
  }
}

/** The scanned fields awaiting confirmation, for the link holder only. */
function scannedFields(session: CollectionSession): PassportFields | undefined {
  if (session.status !== "review") return session.extracted;
  if (!session.extractedEnc) return session.extracted;
  try {
    return JSON.parse(decryptField(session.travellerId, pendingField(session.token), session.extractedEnc)) as PassportFields;
  } catch (error) {
    if (error instanceof DecryptError || error instanceof DataKeyMissingError || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** Public-safe view for the mobile page (traveller + light trip context). */
export function sessionContext(token: string) {
  const session = getSession(token);
  if (!session) return null;
  const trip = db.state.trips.find((t) => t.id === session.tripId);
  const traveller = db.state.users.find((u) => u.id === session.travellerId);
  const org = db.state.organizations.find((o) => o.id === trip?.orgId);
  const organizer = db.state.users.find((u) => u.id === trip?.ownerId);
  if (!trip || !traveller) return null;
  return {
    token: session.token,
    status: session.status,
    extracted: scannedFields(session),
    dietary: session.dietary,
    seatPreference: session.seatPreference,
    ocrMode: getRuntimeMode().mode,
    ocrNotice: getRuntimeMode().mode === "demo" ? DEMO_OCR_NOTICE : undefined,
    traveller: { id: traveller.id, firstName: traveller.firstName, lastName: traveller.lastName },
    trip: {
      id: trip.id,
      destination: trip.destination,
      startDate: trip.startDate,
      endDate: trip.endDate,
    },
    orgName: org?.name,
    organizerName: organizer ? `${organizer.firstName} ${organizer.lastName}` : undefined,
    // Submitting stores the details in the traveller's own profile: with real
    // sign-in the page must show this notice and send acceptNotice: version.
    privacyNotice: PROFILE_NOTICE,
    consentRequired: consentEnforced() && !consentCurrent(traveller.profile),
  };
}

/** Run OCR over the uploaded photo. Sets the session to review with fields. */
export async function runOcr(
  token: string,
  imageDataUrl: string,
): Promise<{
  ok: boolean;
  extracted?: PassportFields;
  error?: string;
  source?: "demo-fixture" | "live-vision";
  simulated?: boolean;
  notice?: string;
}> {
  const session = getSession(token);
  if (!session) return { ok: false, error: "session_not_found" };
  const traveller = db.state.users.find((u) => u.id === session.travellerId);
  if (!traveller) return { ok: false, error: "traveller_not_found" };

  const previousStatus = session.status;
  session.status = "scanning";
  session.updatedAt = new Date().toISOString();

  const simulated = getRuntimeMode().mode === "demo";
  // Do not even invoke the network backend in demo mode, regardless of
  // credentials or image contents. Outputs are stable for each traveller.
  const extracted = simulated ? demoOcr(traveller) : await visionOcr(imageDataUrl);
  if (!extracted) {
    session.status = previousStatus;
    session.updatedAt = new Date().toISOString();
    return { ok: false, error: "vision_unavailable" };
  }
  const source = simulated ? "demo-fixture" : "live-vision";

  holdScanned(session, extracted, simulated);
  session.status = "review";
  session.updatedAt = new Date().toISOString();

  appendAudit({
    orgId: traveller.orgId,
    actorId: traveller.id,
    actorKind: "human",
    action: "collect:ocr",
    subjectKind: "trip",
    subjectId: session.tripId,
    payload: { travellerId: traveller.id, source, simulated },
  });
  return { ok: true, extracted, source, simulated, notice: simulated ? DEMO_OCR_NOTICE : undefined };
}

/**
 * Traveller confirms the (possibly edited) fields → written to their own
 * profile (lib/profile: validated, protected fields encrypted, audited), when
 * the link belongs to an active person of the trip's organisation. With real
 * sign-in the current privacy notice must be accepted (`acceptNotice`), and
 * the plaintext document number and date of birth are then removed from the
 * collection record, which keeps only a masked number.
 * Must run inside db.tx: a refused profile write (ProfileError) rolls back.
 */
export function submitSession(
  token: string,
  fields: PassportFields,
  extras: { dietary?: string; seatPreference?: CollectionSession["seatPreference"]; acceptNotice?: unknown },
): { ok: boolean; error?: string } {
  const session = getSession(token);
  if (!session) return { ok: false, error: "session_not_found" };
  const traveller = db.state.users.find((u) => u.id === session.travellerId);
  const trip = db.state.trips.find((t) => t.id === session.tripId);
  if (!traveller || !trip) return { ok: false, error: "traveller_not_found" };
  if (!writeBackFromCollection(trip, traveller, fields, extras.acceptNotice)) return { ok: false, error: "traveller_not_found" };

  if (getAuthModeRequired()) {
    const { passportNumber, dateOfBirth: _dob, sex: _sex, ...rest } = fields;
    session.extracted = { ...rest, ...(passportNumber ? { passportNumber: maskDocumentNumber(passportNumber.replace(/-/g, "").slice(-4)) } : {}) };
  } else {
    // Demonstration fixture values (labelled DEMO-…), kept for the presentation.
    session.extracted = fields;
  }
  delete session.extractedEnc;
  session.dietary = extras.dietary;
  session.seatPreference = extras.seatPreference;
  session.status = "collected";
  session.updatedAt = new Date().toISOString();

  appendAudit({
    orgId: traveller.orgId,
    actorId: traveller.id,
    actorKind: "human",
    action: "collect:submitted",
    subjectKind: "trip",
    subjectId: session.tripId,
    payload: {
      travellerId: traveller.id,
      // never log the document number itself — just that we got one
      hasPassportNumber: Boolean(fields.passportNumber),
      dietary: extras.dietary ?? null,
    },
  });
  return { ok: true };
}

const getAuthModeRequired = () => consentEnforced();

/* ---------------------------------------------------------------- */
/* OCR backends                                                      */
/* ---------------------------------------------------------------- */

const OCR_PROMPT =
  "You are a passport OCR engine. Read the machine-readable zone and printed " +
  "fields from this passport photo. Reply with ONLY a JSON object, no prose, " +
  'with keys: passportNumber, surname, givenNames, nationality (ISO-3), ' +
  "dateOfBirth (yyyy-mm-dd), sex (M/F), expiryDate (yyyy-mm-dd). Use null for " +
  "any field you cannot read.";

async function visionOcr(imageDataUrl: string): Promise<PassportFields | undefined> {
  // Keep the boundary here too, so future callers cannot accidentally send
  // document images to a provider while the application is in demo mode.
  if (getRuntimeMode().mode !== "live") return undefined;
  const apiKey = process.env.ZHIPU_API_KEY?.trim();
  if (!apiKey || !imageDataUrl?.startsWith("data:image")) return undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const r = await fetch(new URL("chat/completions", VISION_BASE), {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: VISION_MODEL,
        temperature: 0.1,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: OCR_PROMPT },
              { type: "image_url", image_url: { url: imageDataUrl } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!r.ok) return undefined;
    const data = (await r.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    return parseJsonObject(text);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Pull the first {...} block out of a model reply and coerce to PassportFields. */
function parseJsonObject(text: string): PassportFields | undefined {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return undefined;
  try {
    const raw = JSON.parse(match[0]) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const fields: PassportFields = {
      passportNumber: str(raw.passportNumber),
      surname: str(raw.surname),
      givenNames: str(raw.givenNames),
      nationality: str(raw.nationality),
      dateOfBirth: str(raw.dateOfBirth),
      sex: str(raw.sex),
      expiryDate: str(raw.expiryDate),
    };
    return Object.values(fields).some(Boolean) ? fields : undefined;
  } catch {
    return undefined;
  }
}

/** Stable demo fixture, deliberately marked as a non-issued document. */
function demoOcr(traveller: User): PassportFields {
  const seed = parseInt(createHash("md5").update(traveller.id).digest("hex").slice(0, 8), 16);
  const passportNumber = "DEMO-" + String(10_000_000 + (seed % 89_999_999));
  const birthYear = 1978 + (seed % 22);
  const expiryYear = 2029 + (seed % 5);
  const mm = String((seed % 12) + 1).padStart(2, "0");
  const dd = String((seed % 27) + 1).padStart(2, "0");
  return {
    passportNumber,
    surname: traveller.lastName.toUpperCase(),
    givenNames: traveller.firstName.toUpperCase(),
    nationality: "ZAF",
    dateOfBirth: `${birthYear}-${mm}-${dd}`,
    sex: seed % 2 ? "M" : "F",
    expiryDate: `${expiryYear}-${mm}-${dd}`,
  };
}
