/**
 * Pipeline runner.
 *
 *   startTrip(prompt, initiator)     — creates a Trip and runs Stage 1 (PLAN)
 *   advanceTrip(tripId, opKey)       — applies the op's effects, advances stage,
 *                                       runs the next stage's AI
 *   runStageAI(trip, stage)          — composes prompt + tools, calls GLM via
 *                                       runAgentWith, validates output against
 *                                       contract, persists snapshot
 *
 * The runner is the ONLY place that can mutate `trip.stage` and that combines
 * effects with AI calls. Everything else is a pure helper.
 */

import { budgetPosition } from "../policy/budget";
import { appendAudit, db, newId } from "../db/store";
import { getGLM } from "../llm/glm";
import { runAgentWith } from "../agents/runner";
import { resolveCity } from "../agents/inventory-gen";
import { callTool } from "../agents/tools";
import { needsReservation, reserveBookings, settleTripPayment } from "../providers/fulfilment";
import { getReservationProvider, providerNowMs } from "../providers";
import { vatForBookingLeg, vatForReceipt } from "../tax/vat";
import { approverForRole } from "./approver-roles";
import { requireTripOwner } from "../org/approval-policy";
import { approvalKind, assertBookingAuthorised, createApprovalWorkflow, currentApprovalActor, draftApprovalWorkflow, hasGateApproval, resolveRouteAtSubmission, resolveRouteForReapproval, travelCompanions } from "./approval";
import { ApprovalRoutingError, selfServiceCapFor } from "../org/approval-policy";
import { auditDelegations } from "../org/out-of-office";
import { inboxItem, pendingApprovals } from "../org/approval-sla";
import { holdsGrantFrom } from "../auth/access";
import { assertClaimHasReceipts, assertClaimReviewed, decideReceipt, OPEN_STATES, screenClaim } from "../expenses/queue";
import { getAuthMode } from "../server/config";
import { getRuntimeMode } from "../server/config";
import { applyParty, baseCityFor, parseDemoBrief, runDemoStage, syncExpenseTotal, type BriefContext } from "./demo";
import { BriefEditError, checkBriefFields, peopleOf, readBriefEdit, type BriefChanges } from "./brief-edit";
import { partySize } from "./party-size";
import { sampleExpenseReceipts, scenarioForSeedCart } from "./scenarios";
import { assertDestinationAllowed, assertSubmissionJustified, cleanJustification, evaluateTripPolicy, holdForJustification, recordJustification, recordPolicyAtSubmission, refreshTripPolicy, submissionNeedsJustification } from "../policy";
import { RequoteError, requoteExpiredLegs } from "../providers/requote";
import { recordAlternatives } from "../policy/alternatives";
import { businessNowIso, businessNowMs, businessToday } from "./clock";
import { checkProfilesBeforeBooking } from "./readiness";
import { CHANGE_REQUEST_OPS, ChangeRequestError, decideChangeRequest, openChangeRequest, pendingChangeRequest } from "./changes";
import { personas, safiriDslPrimer } from "../agents/prompts";
import { parseDSL, type DSLNode } from "../parser/dsl";
import {
  ContractViolationError,
  validateAgainstContract,
} from "./contract-check";
import {
  BOOKING_PIPELINE,
  EXPENSE_PIPELINE,
  ALL_STAGES,
  getStage,
  operationFor,
  pipelineForStage,
  type EffectSpec,
  type StageSpec,
  type StageKey,
  type OperationSpec,
} from "./stages";
import type {
  AiToolCall,
  BookingLeg,
  PipelineKind,
  StageOutput,
  Trip,
  TripStage,
  User,
} from "../db/schema";

/* ============================================================ */
/* Pipeline tuning constants                                     */
/* ============================================================ */

/** Re-approval trigger: cart total over approved cap by more than this
 *  fraction reroutes PAY → APPROVE. (PRD §12 Q5 — per-org override later.) */
const REAPPROVAL_THRESHOLD = 0.05;

/** Confirm-cart fast-forward (PRD §12 Q2): if the SEARCH cart is within this
 *  fraction of the approved estimate, auto-advance past confirm-cart — the
 *  human already signed off on that number. Any larger drift stops the
 *  cascade so the traveller confirms the *actual* itinerary once. */
const CONFIRM_CART_SOFT_THRESHOLD = 0.005;

/* ============================================================ */
/* Brief extraction — turns free-text prompt into structured     */
/* destination + dates + paxCount BEFORE the PLAN-stage agent    */
/* runs. Falls back to defaults if GLM unavailable.              */
/* ============================================================ */

export interface ParsedBrief {
  destination?: string;
  origin?: string;
  startDate?: string; // ISO
  endDate?: string;   // ISO
  paxCount?: number;
  purpose?: string;
  /** The departure city was taken from the requester's base city, not said. */
  originFromBase?: boolean;
  /** Hard time constraint at destination, e.g. "17:00" — user said "must arrive by 5pm". */
  arriveByLocal?: string;
  /** Hard departure cut-off, e.g. "before 09:00 SAST". */
  departByLocal?: string;
  /** Anything else worth preserving — meeting venue, hotel preferences, etc. */
  notes?: string;
  /** Who travels, when the organisation's people were known (round 12 Z2): named colleagues and seats still to be named. */
  party?: { namedIds: string[]; unnamed: number };
}

/** What the intake knows about the requester: base city, and the organisation's people for names. */
export function briefContextFor(ownerId: string): BriefContext {
  const owner = db.state.users.find((u) => u.id === ownerId);
  return {
    baseCity: baseCityFor(ownerId),
    ...(owner ? { people: peopleOf(owner.orgId, owner.id), self: { id: owner.id, firstName: owner.firstName, lastName: owner.lastName, department: owner.department } } : {}),
  };
}

export type BriefParseResult =
  | { status: "complete"; brief: ParsedBrief }
  | { status: "needs-clarification"; question: string; missing: string[]; brief: ParsedBrief };

export interface BriefTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * Multi-turn brief parser. Takes the full conversation so far and either
 * returns a complete brief OR a single clarifying question.
 *
 * Critical rule: when the user gives an arrival time but no return date,
 * DO NOT default to same-day return. A 5pm arrival can't be a same-day
 * round-trip. Ask.
 */
export async function parseBriefConversation(
  turns: BriefTurn[],
  opts: { deterministic?: boolean; context?: BriefContext } = {},
): Promise<BriefParseResult> {
  const result = await parseBriefWithModelOrLocal(turns, opts);
  // Names are always resolved against the organisation here, whichever parser read the text.
  if (!opts.context?.people || result.brief.party) return result;
  return applyParty(result, turns, opts.context, turns.some((t) => t.role === "user" && /[\u3400-\u9fff]/.test(t.content)));
}

async function parseBriefWithModelOrLocal(
  turns: BriefTurn[],
  opts: { deterministic?: boolean; context?: BriefContext } = {},
): Promise<BriefParseResult> {
  const glm = getGLM();
  const local = () => parseDemoBrief(turns, new Date(businessNowMs()), opts.context);
  if (opts.deterministic || !glm) return local();
  const today = businessToday();
  const baseCity = opts.context?.baseCity;
  const system = [
    "You are a travel brief intake assistant. You have ONE job: turn a",
    "free-text travel request into a structured brief, asking ONE",
    "clarifying question at a time when key info is missing.",
    "",
    `Today's date is ${today}. Resolve relative dates (\"tomorrow\", \"明天\",`,
    "\"next Tuesday\", \"下周三\") to absolute ISO dates.",
    "",
    "Reply with ONE JSON object — no prose, no markdown, no code fences. Schema:",
    "{",
    '  "status": "complete" | "needs-clarification",',
    '  "question": "<your single clarifying question in the user\'s language; only when status=needs-clarification>",',
    '  "missing": ["<field name>", ...],',
    '  "brief": {',
    '    "destination": "<primary city, plain English | null>",',
    '    "origin": "<departure city | null>",',
    '    "startDate": "<outbound YYYY-MM-DD | null>",',
    '    "endDate": "<return YYYY-MM-DD | null>",',
    '    "paxCount": <integer; null if unknown>,',
    '    "purpose": "<one clause | null>",',
    '    "arriveByLocal": "<HH:MM 24h destination-local | null>",',
    '    "departByLocal": "<HH:MM 24h | null>",',
    '    "notes": "<anything else important | null>"',
    "  }",
    "}",
    "",
    "When to ask vs proceed:",
    baseCity
      ? `- If origin is missing → use the traveller's base city, ${baseCity}, and say so in the brief notes.`
      : "- If origin is missing → ASK. Never assume a departure city.",
    "- If destination is missing → ASK.",
    "- If startDate is missing → ASK.",
    "- If endDate is missing AND user gave an arrival time → ASK (\"5pm arrival\" can NOT be same-day return).",
    "- If endDate is missing AND no arrival constraint AND the wording strongly implies a quick same-day trip (e.g. \"a day-trip\", \"just for the morning meeting\") → proceed with same-day return.",
    "- If endDate is missing in ALL other cases → ASK \"When are you returning?\"",
    "- If paxCount is missing → default to 1 silently (do NOT ask).",
    "- If purpose is missing → leave null silently (do NOT ask).",
    "",
    "Asking style:",
    "- One question per turn. The user is busy.",
    "- Match the user's language (Chinese in / Chinese out, English in / English out).",
    "- Concrete: \"When are you flying back to Hangzhou?\" not \"Could you provide more details?\"",
    "",
    "Translation:",
    "- Chinese / Afrikaans / Zulu / French / Arabic city names → English (\"北京\" → \"Beijing\", \"上海\" → \"Shanghai\").",
    "- \"下午五点前到\" / \"by 5pm\" / \"before 17:00\" → arriveByLocal: \"17:00\".",
    "",
    "Once all critical fields are present, return status=\"complete\" — do NOT keep asking.",
  ].join("\n");

  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: system },
    ...turns.map((t) => ({ role: t.role, content: t.content } as const)),
  ];

  let raw = "";
  try {
    const resp = await glm.chat(messages, { temperature: 0, max_tokens: 400, timeoutMs: 15_000 });
    raw = (resp.choices?.[0]?.message?.content ?? "").trim();
  } catch {
    return local();
  }

  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return local();
  let json: any;
  try {
    json = JSON.parse(m[0]);
  } catch {
    return local();
  }

  const toIso = (d?: string) => {
    if (!d || typeof d !== "string") return undefined;
    const s = d.length === 10 ? `${d}T09:00:00.000Z` : d;
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
  };
  const str = (v: any) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const b = json.brief ?? {};
  const brief: ParsedBrief = {
    destination: str(b.destination),
    origin: str(b.origin),
    startDate: toIso(b.startDate),
    endDate: toIso(b.endDate),
    paxCount: Number.isInteger(b.paxCount) && b.paxCount > 0 ? b.paxCount : undefined,
    purpose: str(b.purpose),
    arriveByLocal: str(b.arriveByLocal),
    departByLocal: str(b.departByLocal),
    notes: str(b.notes),
  };

  if (!brief.origin && baseCity && baseCity !== brief.destination) {
    brief.origin = baseCity;
    brief.originFromBase = true;
  }
  if (json.status === "needs-clarification" && typeof json.question === "string" && json.question.trim()) {
    return {
      status: "needs-clarification",
      question: json.question.trim(),
      missing: Array.isArray(json.missing) ? json.missing.map(String) : [],
      brief,
    };
  }
  if (!brief.origin || !brief.destination || !brief.startDate || !brief.endDate) return local();
  return { status: "complete", brief };
}


const MISSING_LABELS: Record<string, [string, string]> = {
  destination: ["destination", "目的地"],
  origin: ["departure city", "出发城市"],
  startDate: ["departure date", "出发日期"],
  endDate: ["return date", "返回日期"],
};

/** What a view may show of a brief that is still being asked about. */
function clarificationView(result: BriefParseResult, zh: boolean) {
  const b = result.brief;
  const missing = result.status === "needs-clarification" ? result.missing : [];
  return {
    missingLabels: [...new Set(missing.map((key) => MISSING_LABELS[key]?.[zh ? 1 : 0] ?? (zh ? "其他信息" : "more detail")))],
    understood: {
      origin: b.origin,
      destination: b.destination,
      startDate: b.startDate,
      endDate: missing.includes("endDate") ? undefined : b.endDate,
      paxCount: b.paxCount,
      originFromBase: b.originFromBase || undefined,
    },
  };
}

/* ============================================================ */
/* startTrip                                                     */
/* ============================================================ */

export interface StartTripOpts {
  initiatorId?: string;
  pipeline?: PipelineKind; // default "booking"
  /** Optional seed: pre-populate destination + travellers etc. (testing). */
  tripSeed?: Partial<Trip>;
  /** Traveller's reason if the planned cart is outside policy (min 10 characters). */
  justification?: string;
  /** Force local demo tools and fixed stage copy even in explicit live mode. */
  deterministic?: boolean;
  /** Test mode: throw on contract violation. Default false. */
  strict?: boolean;
}

export async function startTrip(
  prompt: string,
  opts: StartTripOpts = {},
): Promise<Trip> {
  const initiator = resolveInitiator(opts.initiatorId);
  if (!initiator) throw new Error("no users seeded — call /api/health first");

  const pipeline = opts.pipeline ?? "booking";
  const firstStage = pipeline === "booking" ? BOOKING_PIPELINE[0] : EXPENSE_PIPELINE[0];

  // A seed supplies travel inputs only. Approval/payment/state fields are
  // server-owned even when the request came from a built-in demo tile.
  const allowedSeedFields = new Set(["ownerId", "travellerIds", "origin", "destination", "startDate", "endDate", "costCentreId", "bookings", "seedReceipts", "paxCount", "brief", "approvalWorkflow", "sourceTripId", "pattern"]);
  const tripSeed = Object.fromEntries(Object.entries(structuredClone(opts.tripSeed ?? {})).filter(([key]) => allowedSeedFields.has(key))) as Record<string, unknown>;
  // A built-in scenario's exact cart brings its server-defined policy reason.
  const fixtureReason = scenarioForSeedCart(opts.tripSeed?.bookings)?.justification;
  if (Array.isArray(tripSeed.bookings)) {
    // Seeded legs are fixture prices, not search offers: VAT and data source
    // are server-owned, and no offer or quote can be imported.
    const vatContext = { origin: tripSeed.origin as string | undefined, destination: tripSeed.destination as string | undefined };
    tripSeed.bookings = tripSeed.bookings.map((booking: BookingLeg) => {
      const vat = vatForBookingLeg(booking, vatContext);
      return {
        ...booking, status: "draft", reference: undefined, heldUntil: undefined,
        offerId: undefined, quotedAt: undefined, quoteExpiresAt: undefined,
        source: "demo", vatZar: vat.vatZar, vatCategory: vat.category,
      };
    });
  }
  if (tripSeed.approvalWorkflow) {
    const kind = (tripSeed.approvalWorkflow as { kind?: string }).kind;
    tripSeed.approvalWorkflow = { kind: kind === "self" || kind === "dual" ? kind : "single" };
  }
  const seedReceipts = Boolean(tripSeed.seedReceipts);
  const explicitOwnerId = tripSeed.ownerId as string | undefined;
  const explicitTravellerIds = tripSeed.travellerIds as string[] | undefined;
  delete tripSeed.seedReceipts;

  // On-behalf grant check: if the trip's owner isn't the initiator, the
  // initiator must hold a valid grant from the owner. Without this, any user
  // could spoof a trip on someone else's cost centre.
  let onBehalfGrantId: string | undefined;
  if (explicitOwnerId && explicitOwnerId !== initiator.id) {
    const grants = initiator.onBehalfGrants ?? [];
    const now = businessNowMs();
    const valid = grants.find((g) =>
      g.grantorId === explicitOwnerId &&
      Number.isFinite(Date.parse(g.validUntil)) &&
      Date.parse(g.validUntil) > now,
    );
    if (!valid) {
      throw new Error(
        `${initiator.id} has no valid on-behalf grant to book for ${explicitOwnerId}`,
      );
    }
    onBehalfGrantId = valid.id;
  }

  // Free-text prompt → structured brief. Only runs when the caller didn't
  // already provide destination + dates (i.e. scenario fixtures skip this).
  const hasCompleteSeed = tripSeed.origin && tripSeed.destination && tripSeed.startDate && tripSeed.endDate;
  const briefNeeded = !hasCompleteSeed && pipeline === "booking";
  const intakePrompt = [prompt, tripSeed.origin && `from ${tripSeed.origin}`, tripSeed.destination && `to ${tripSeed.destination}`, tripSeed.startDate && `depart ${String(tripSeed.startDate).slice(0, 10)}`, tripSeed.endDate && `return ${String(tripSeed.endDate).slice(0, 10)}`].filter(Boolean).join(". ");
  const parseResult: BriefParseResult = briefNeeded
    ? await parseBriefConversation([{ role: "user", content: intakePrompt }], { ...opts, context: briefContextFor(explicitOwnerId ?? initiator.id) })
    : { status: "complete", brief: {} };
  const brief = parseResult.brief;
  const needsClarification = parseResult.status === "needs-clarification";

  // Merge order: tripSeed wins > brief > defaults. paxCount comes from seed
  // first, then brief, then 1.
  const paxCount = Number(tripSeed.paxCount ?? brief.paxCount ?? 1);
  const seedPartySize = Number.isInteger(tripSeed.paxCount) ? Number(tripSeed.paxCount) : null;
  delete tripSeed.paxCount;

  // Resolve traveller list: explicit > paxCount-based teammate lookup > [initiator].
  // Teammates are filled in from active members only.
  let travellerIds = explicitTravellerIds;
  // A typed request names its travellers (round 12 Z2): named colleagues
  // travel, seats counted but not named wait to be named. A fixture's party
  // size (tripSeed.paxCount) still fills seats with colleagues.
  let unnamedTravellers = 0;
  if (!travellerIds && seedPartySize === null && brief.party) {
    travellerIds = [initiator.id, ...brief.party.namedIds.filter((id) => id !== initiator.id)];
    unnamedTravellers = brief.party.unnamed;
  }
  if (!travellerIds) {
    if (paxCount > 1) {
      // Colleagues who would approve the trip are picked only when nobody else is available.
      travellerIds = [initiator.id, ...travelCompanions(initiator, paxCount - 1)];
    } else {
      travellerIds = [initiator.id];
    }
  }

  // A fixture cart is priced for its party (the guided demo: five people).
  // When the organisation cannot staff that party, the fixture is not used:
  // the plan prices a cart for the people actually on the trip, and the
  // trip waits for review like a typed request (round 11 Y2).
  let shortParty: { requested: number; found: number } | null = null;
  if (pipeline === "booking" && seedPartySize !== null && Array.isArray(tripSeed.bookings) && tripSeed.bookings.length > 0 && seedPartySize > travellerIds.length) {
    shortParty = { requested: seedPartySize, found: travellerIds.length };
    delete tripSeed.bookings;
  }

  const tripId = newId("TRIP");
  const businessNow = businessNowMs();
  const trip: Trip = {
    id: tripId,
    orgId: initiator.orgId,
    pattern: "01",
    pipeline,
    ownerId: explicitOwnerId ?? initiator.id,
    travellerIds,
    origin: brief.origin ?? "",
    destination: brief.destination ?? "",
    startDate:
      brief.startDate ?? new Date(businessNow + 7 * 86400000).toISOString(),
    endDate:
      brief.endDate ?? new Date(businessNow + 10 * 86400000).toISOString(),
    costCentreId: initiator.costCentreId,
    status: firstStage.tripStatusOnEnter,
    stage: firstStage.key,
    stageOutputs: [],
    initialPrompt: prompt,
    brief: {
      purpose: brief.purpose,
      originFromBase: brief.originFromBase || undefined,
      arriveByLocal: brief.arriveByLocal,
      departByLocal: brief.departByLocal,
      notes: brief.notes,
      status: needsClarification ? "needs-clarification" : "complete",
      pendingQuestion: needsClarification && parseResult.status === "needs-clarification" ? parseResult.question : undefined,
      missing: needsClarification && parseResult.status === "needs-clarification" ? parseResult.missing : undefined,
      conversation: [
        { role: "user", content: prompt, at: new Date().toISOString() },
        ...(needsClarification && parseResult.status === "needs-clarification"
          ? [{ role: "assistant" as const, content: parseResult.question, at: new Date().toISOString() }]
          : []),
      ],
    },
    totalZar: 0,
    bookings: [],
    approvals: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...tripSeed,
  };
  // A cart the server supplied (a scenario fixture, the guided demo, the
  // sample seed) is submitted as today; one Safiri builds from what a person
  // typed waits at plan for that person to review it and submit (round 10 R1).
  const fixtureCart = Array.isArray(tripSeed.bookings) && tripSeed.bookings.length > 0;
  if (pipeline === "booking" && !fixtureCart) trip.reviewBeforeSubmit = true;
  if (unnamedTravellers > 0) trip.unnamedTravellers = unnamedTravellers;
  trip.brief = {
    ...trip.brief,
    status: needsClarification ? "needs-clarification" : "complete",
    pendingQuestion: parseResult.status === "needs-clarification" ? parseResult.question : undefined,
    missing: parseResult.status === "needs-clarification" ? parseResult.missing : undefined,
    ...(needsClarification ? clarificationView(parseResult, /[\u3400-\u9fff]/.test(prompt)) : { missingLabels: undefined, understood: undefined }),
    conversation: [
      { role: "user", content: intakePrompt, at: new Date().toISOString() },
      ...(parseResult.status === "needs-clarification" ? [{ role: "assistant" as const, content: parseResult.question, at: new Date().toISOString() }] : []),
    ],
  };
  // Only the requested kind is recorded now; approvers are resolved at submission.
  if (pipeline === "booking") trip.approvalWorkflow = draftApprovalWorkflow(trip);
  else delete trip.approvalWorkflow;
  if (tripSeed.bookings) {
    trip.totalZar = trip.bookings.reduce((s, b) => s + b.amountZar, 0);
    trip.approvedCapZar = undefined;
  }
  db.state.trips.push(trip);
  if (pipeline === "booking") refreshTripPolicy(trip);
  if (shortParty) {
    appendAudit({
      orgId: trip.orgId, actorId: "SYSTEM", actorKind: "system", action: SHORT_PARTY_ACTION,
      subjectKind: "trip", subjectId: trip.id,
      payload: { ...shortParty, travellerIds: trip.travellerIds, note: "The example cart is for a larger party than the organisation can staff; the cart is priced for these travellers instead." },
    });
  }

  if (seedReceipts) {
    seedJoburgReceipts(trip);
  }

  appendAudit({
    orgId: trip.orgId,
    actorId: initiator.id,
    actorKind: "human",
    action: `pipeline:start:${pipeline}`,
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { prompt, stage: firstStage.key, brief },
  });

  if (onBehalfGrantId) {
    appendAudit({
      orgId: trip.orgId,
      actorId: initiator.id,
      actorKind: "human",
      action: "trip:on-behalf:grant-verified",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: {
        grantId: onBehalfGrantId,
        granteeId: initiator.id,
        grantorId: explicitOwnerId,
      },
    });
  }

  // Skip running the PLAN stage AI if we're still waiting on the user to
  // clarify essential brief info. The Trip Brief view will render the
  // pending question + a reply box instead.
  if (!needsClarification) {
    await runStageSafe(trip, firstStage, initiator.id, opts);
    if (pipeline === "booking" && trip.stage === "plan" && trip.bookings.length > 0) {
      const reason = cleanJustification(opts.justification) ?? fixtureReason;
      if (reason && submissionNeedsJustification(trip)) recordJustification(trip, reason, initiator.id, evaluateTripPolicy(trip));
    }
    if (pipeline === "booking") refreshTripPolicy(trip);
    // Fixture carts cascade PLAN → APPROVE so the presentation opens on a
    // prepared decision. A typed request stops at PLAN with its cart and
    // options for the traveller to submit (trip.reviewBeforeSubmit). Either
    // way an out-of-policy cart without a reason is held for one.
    const held = pipeline === "booking" && trip.stage === "plan" && trip.bookings.length > 0 && holdForJustification(trip);
    if (pipeline === "booking" && fixtureCart && trip.stage === "plan" && trip.bookings.length > 0 && !held) {
      try {
        await advanceTrip(trip.id, "confirm-plan", {
          actorId: initiator.id,
          deterministic: opts.deterministic,
          strict: opts.strict,
        });
      } catch (error) {
        // An unroutable trip is refused outright (409), as before; any other
        // failure leaves the trip at plan — soft fail.
        if (error instanceof ApprovalRoutingError) throw error;
      }
    }
  }
  return trip;
}

/**
 * Re-open the brief for editing. Flips brief.status back to
 * "needs-clarification" with a free-form question. The user's next reply
 * goes through clarifyTrip as normal — the parser sees the full history
 * (original prompt, prior Q&A, "what would you like to change?", new reply)
 * and re-extracts the brief.
 *
 * Only allowed while the trip is still in PLAN (or earlier) — we don't
 * support editing a brief after approval has been requested.
 */
export async function openBriefEdit(
  tripId: string,
  question?: string,
): Promise<Trip> {
  const trip = db.state.trips.find((t) => t.id === tripId);
  if (!trip) throw new Error(`trip not found: ${tripId}`);
  if (trip.stage && trip.stage !== "plan") {
    throw new Error(`cannot edit brief once stage advanced to ${trip.stage}`);
  }
  if (trip.brief?.editing) return trip;
  const now = new Date().toISOString();
  const q = question?.trim() || "What would you like to change? You can change the destination, the departure city, the dates or who travels, for example \"add Ayesha Patel\" or \"return on 16 January\". Nothing changes until you answer.";
  const conversation = trip.brief?.conversation ?? [];
  conversation.push({ role: "assistant", content: q, at: now });
  // The trip, its cart and total stay as they are while the question is open
  // (round 12 Z3); the brief view shows the current values.
  trip.brief = {
    ...trip.brief,
    status: "needs-clarification",
    pendingQuestion: q,
    missing: [],
    missingLabels: [],
    understood: {
      origin: trip.origin || undefined,
      destination: trip.destination || undefined,
      startDate: trip.startDate,
      endDate: trip.endDate,
      paxCount: partySize(trip),
      originFromBase: trip.brief?.originFromBase,
    },
    editing: { openedAt: now, since: conversation.length - 1 },
    conversation,
  };
  trip.updatedAt = now;
  appendAudit({
    orgId: trip.orgId,
    actorId: trip.ownerId,
    actorKind: "human",
    action: "trip:brief:edit-open",
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { question: q },
  });
  return trip;
}

/**
 * Continue the brief conversation. Appends the user's reply, re-runs the
 * parser with the full history, and either advances to PLAN or stores the
 * next question.
 */
export async function clarifyTrip(
  tripId: string,
  userReply: string,
  opts: { strict?: boolean; deterministic?: boolean } = {},
): Promise<Trip> {
  const trip = db.state.trips.find((t) => t.id === tripId);
  if (!trip) throw new Error(`trip not found: ${tripId}`);
  if (trip.brief?.status !== "needs-clarification") {
    throw new NotAwaitingClarificationError();
  }
  // An answer to "What would you like to change?" changes only what it names.
  if (trip.brief.editing) return answerBriefEdit(trip, userReply, opts);

  const now = new Date().toISOString();
  const conversation = trip.brief.conversation ?? [];
  conversation.push({ role: "user", content: userReply, at: now });

  const turns: BriefTurn[] = conversation.map((c) => ({ role: c.role, content: c.content }));
  const parseResult = await parseBriefConversation(turns, { ...opts, context: briefContextFor(trip.ownerId) });

  if (parseResult.status === "needs-clarification") {
    conversation.push({
      role: "assistant",
      content: parseResult.question,
      at: new Date().toISOString(),
    });
    const partial = parseResult.brief;
    if (partial.destination) trip.destination = partial.destination;
    if (partial.origin) trip.origin = partial.origin;
    trip.brief = {
      ...trip.brief,
      purpose: partial.purpose ?? trip.brief?.purpose,
      arriveByLocal: partial.arriveByLocal,
      departByLocal: partial.departByLocal ?? trip.brief?.departByLocal,
      notes: partial.notes ?? trip.brief?.notes,
      status: "needs-clarification",
      pendingQuestion: parseResult.question,
      missing: parseResult.missing,
      ...clarificationView(parseResult, turns.some((t) => t.role === "user" && /[\u3400-\u9fff]/.test(t.content))),
      conversation,
    };
    trip.updatedAt = new Date().toISOString();
    appendAudit({
      orgId: trip.orgId,
      actorId: trip.ownerId,
      actorKind: "human",
      action: "trip:clarify:reply",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { question: parseResult.question, missing: parseResult.missing },
    });
    return trip;
  }

  // Brief is complete — backfill trip fields and run the PLAN stage AI.
  const b = parseResult.brief;
  if (b.destination) trip.destination = b.destination;
  if (b.origin) trip.origin = b.origin;
  if (b.startDate) trip.startDate = b.startDate;
  if (b.endDate) trip.endDate = b.endDate;
  if (b.party) {
    // Named colleagues travel; counted seats nobody named wait to be named (round 12 Z2).
    trip.travellerIds = [trip.ownerId, ...b.party.namedIds.filter((id) => id !== trip.ownerId)];
    if (b.party.unnamed > 0) trip.unnamedTravellers = b.party.unnamed;
    else delete trip.unnamedTravellers;
  } else if (b.paxCount && trip.travellerIds.length !== b.paxCount) {
    // Expand traveller list using teammates from the same dept.
    const initiator = db.state.users.find((u) => u.id === trip.ownerId);
    if (initiator) {
      trip.travellerIds = [trip.ownerId, ...travelCompanions(initiator, b.paxCount - 1)];
    }
  }
  // Editing an unsubmitted brief invalidates the previous itinerary quote,
  // and with it any policy reason given for that quote.
  trip.bookings = [];
  delete trip.policyJustification;
  delete trip.submissionHold;
  trip.totalZar = 0;
  trip.approvedCapZar = undefined;
  trip.brief = {
    ...trip.brief,
    purpose: b.purpose ?? trip.brief?.purpose,
    originFromBase: b.originFromBase || undefined,
    arriveByLocal: b.arriveByLocal ?? trip.brief?.arriveByLocal,
    departByLocal: b.departByLocal ?? trip.brief?.departByLocal,
    notes: b.notes ?? trip.brief?.notes,
    status: "complete",
    pendingQuestion: undefined,
    missing: undefined,
    missingLabels: undefined,
    understood: undefined,
    conversation,
  };
  trip.updatedAt = new Date().toISOString();

  appendAudit({
    orgId: trip.orgId,
    actorId: trip.ownerId,
    actorKind: "human",
    action: "trip:clarify:complete",
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { brief: b },
  });

  // Run PLAN stage AI now that we have full info.
  const firstStage = (trip.pipeline === "expense" ? EXPENSE_PIPELINE : BOOKING_PIPELINE)[0];
  await runStageSafe(trip, firstStage, trip.ownerId, opts);
  refreshTripPolicy(trip);

  // A brief completed by answering Safiri's questions is a typed request:
  // the cart waits at PLAN for the traveller to review and submit. An
  // out-of-policy cart is marked for a reason at once. Records from before
  // round 10 (no reviewBeforeSubmit) keep the old cascade.
  const held = trip.pipeline !== "expense" && trip.stage === "plan" && trip.bookings.length > 0 && holdForJustification(trip);
  if (trip.pipeline !== "expense" && !trip.reviewBeforeSubmit && trip.stage === "plan" && trip.bookings.length > 0 && !held) {
    try {
      await advanceTrip(trip.id, "confirm-plan", {
        actorId: trip.ownerId,
        deterministic: opts.deterministic,
        strict: opts.strict,
      });
    } catch {
      /* soft fail — user can still see brief view and confirm manually */
    }
  }
  return trip;
}

/* ------------------------------------------------------------ */
/* Brief edits at PLAN (round 12 Z1, Z3, Z4)                      */
/* ------------------------------------------------------------ */

export const BRIEF_EDIT_APPLIED = "trip:brief:edit-applied";
export const BRIEF_EDIT_KEPT = "trip:brief:edit-kept";
export const BRIEF_EDIT_ASKED = "trip:brief:edit-asked";

/** Only the owner, or someone booking on their behalf, changes the brief. */
function assertBriefEditor(trip: Trip, actorId: string): User | undefined {
  const actor = db.state.users.find((u) => u.id === actorId);
  if (actorId === trip.ownerId) return actor;
  if (getAuthMode() !== "required") return actor;
  if (actor && holdsGrantFrom(actor, trip.ownerId)) return actor;
  throw new Error("actor not allowed: only the trip's owner, or someone booking on their behalf, can change the brief.");
}

function assertAtPlan(trip: Trip): void {
  if ((trip.stage ?? "plan") !== "plan") throw new BriefEditError(`The brief can only be changed before the trip is submitted (it is at ${trip.stage}).`, "stage", 409);
  if (trip.pipeline === "expense") throw new BriefEditError("An expense claim has no brief to change.", "pipeline", 409);
}

/** Close the edit question and show the brief as complete again. */
function closeBriefEdit(trip: Trip): void {
  trip.brief = {
    ...trip.brief,
    status: "complete",
    pendingQuestion: undefined,
    missing: undefined,
    missingLabels: undefined,
    understood: undefined,
    editing: undefined,
  };
}

/** "Keep it as it is": the open edit closes; nothing about the trip changes. */
async function keepBrief(trip: Trip, actorId: string): Promise<Trip> {
  assertAtPlan(trip);
  assertBriefEditor(trip, actorId);
  if (!trip.brief?.editing) return trip;
  const at = new Date().toISOString();
  trip.brief.conversation = [...(trip.brief.conversation ?? []), { role: "user", content: "Keep it as it is.", at }];
  closeBriefEdit(trip);
  trip.updatedAt = at;
  appendAudit({ orgId: trip.orgId, actorId, actorKind: "human", action: BRIEF_EDIT_KEPT, subjectKind: "trip", subjectId: trip.id, payload: { businessAt: businessNowIso() } });
  return trip;
}

/** Explicit fields from a form (operation "update-brief"): validated, applied, re-planned. */
async function updateBrief(trip: Trip, actorId: string, args: Record<string, unknown> | undefined, opts: AdvanceOpts): Promise<Trip> {
  assertAtPlan(trip);
  const actor = assertBriefEditor(trip, actorId);
  const changes = checkBriefFields(trip, args, actor, businessToday(), getAuthMode() === "required");
  return applyBriefEdit(trip, changes, actorId, "form", opts);
}

/** A typed answer to the edit question. */
async function answerBriefEdit(trip: Trip, reply: string, opts: { strict?: boolean; deterministic?: boolean }): Promise<Trip> {
  assertAtPlan(trip);
  const at = new Date().toISOString();
  const conversation = trip.brief!.conversation ?? [];
  conversation.push({ role: "user", content: reply, at });
  trip.brief!.conversation = conversation;
  const since = trip.brief!.editing!.since;
  const turns = conversation.slice(since + 1).map((c) => ({ role: c.role, content: c.content }));
  const reading = readBriefEdit(trip, turns, businessToday());
  if (reading.keep) return keepBrief(trip, trip.ownerId);
  if (reading.question) {
    conversation.push({ role: "assistant", content: reading.question, at: new Date().toISOString() });
    trip.brief = { ...trip.brief, pendingQuestion: reading.question };
    trip.updatedAt = new Date().toISOString();
    appendAudit({ orgId: trip.orgId, actorId: trip.ownerId, actorKind: "human", action: BRIEF_EDIT_ASKED, subjectKind: "trip", subjectId: trip.id, payload: { reply, question: reading.question } });
    return trip;
  }
  return applyBriefEdit(trip, reading.changes, trip.ownerId, "typed", opts);
}

/**
 * Apply brief changes and prepare a new cart for the trip as it now is: the
 * same plan stage as a new request, and the trip waits at PLAN for review.
 */
async function applyBriefEdit(trip: Trip, changes: BriefChanges, actorId: string, via: "typed" | "form", opts: { strict?: boolean; deterministic?: boolean }): Promise<Trip> {
  const before = { origin: trip.origin, destination: trip.destination, startDate: trip.startDate, endDate: trip.endDate, travellerIds: [...trip.travellerIds], unnamedTravellers: trip.unnamedTravellers ?? 0, costCentreId: trip.costCentreId };
  const at = (d: string) => `${d}T09:00:00.000Z`;
  if (changes.origin) { trip.origin = changes.origin; if (trip.brief) trip.brief.originFromBase = undefined; }
  if (changes.destination) trip.destination = changes.destination;
  if (changes.startDate) trip.startDate = at(changes.startDate);
  if (changes.endDate) trip.endDate = at(changes.endDate);
  if (changes.travellerIds) trip.travellerIds = changes.travellerIds;
  if (changes.unnamedTravellers !== undefined) {
    if (changes.unnamedTravellers > 0) trip.unnamedTravellers = changes.unnamedTravellers;
    else delete trip.unnamedTravellers;
  }
  if (changes.costCentreId) trip.costCentreId = changes.costCentreId;
  if (changes.purpose) trip.brief = { ...trip.brief, purpose: changes.purpose };
  if (changes.arriveByLocal !== undefined) trip.brief = { ...trip.brief, arriveByLocal: changes.arriveByLocal ?? undefined };
  if (trip.endDate < trip.startDate) throw new BriefEditError("The return date cannot be before the departure date.", "endDate");
  const reply = via === "form" ? `Changed: ${Object.keys(changes).join(", ")}.` : undefined;
  if (reply) trip.brief = { ...trip.brief, conversation: [...(trip.brief?.conversation ?? []), { role: "user", content: reply, at: new Date().toISOString() }] };
  closeBriefEdit(trip);
  // The old cart and any reason given for it no longer apply.
  trip.bookings = [];
  delete trip.policyJustification;
  delete trip.submissionHold;
  trip.totalZar = 0;
  trip.approvedCapZar = undefined;
  trip.reviewBeforeSubmit = true;
  trip.updatedAt = new Date().toISOString();
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: BRIEF_EDIT_APPLIED, subjectKind: "trip", subjectId: trip.id,
    payload: { via, changes, before, businessAt: businessNowIso() },
  });
  if (trip.pipeline !== "expense") trip.approvalWorkflow = draftApprovalWorkflow(trip);
  await runStageSafe(trip, BOOKING_PIPELINE[0], actorId, opts);
  refreshTripPolicy(trip);
  if (trip.stage === "plan" && trip.bookings.length > 0) holdForJustification(trip);
  return trip;
}

/** Wraps runStageAI so non-strict callers swallow ALL errors (including GLM
 *  network failures). The trip still gets a snapshot recorded with
 *  contractOk=false; the human view continues. */
async function runStageSafe(
  trip: Trip,
  stage: StageSpec,
  actorId: string,
  opts: { deterministic?: boolean; strict?: boolean },
): Promise<void> {
  try {
    await runStageAI(trip, stage, actorId, opts);
  } catch (e) {
    if (opts.strict) throw e;
    // Non-strict, user-facing (PRD §12 Q11): a stage-level failure (GLM 5xx,
    // timeout) shouldn't leave a blank bubble. Render a graceful card + a Retry
    // action instead of an empty snapshot. Tool-level failures never reach here
    // — callTool turns those into tool results the model recovers from in-loop.
    const fallbackDsl = stageFailureDsl(stage);
    trip.stageOutputs = trip.stageOutputs ?? [];
    trip.stageOutputs.push({
      stage: stage.key,
      dsl: fallbackDsl,
      nodes: parseDSL(fallbackDsl) as unknown,
      toolCalls: [],
      contractOk: false,
      ranAt: new Date().toISOString(),
      durationMs: 0,
    });
    appendAudit({
      orgId: trip.orgId,
      actorId: stage.persona,
      actorKind: "ai",
      action: `ai:stage:soft-fail:${stage.key}`,
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { error: (e as Error).message },
    });
  }
}

/**
 * Rewrite an expense claim's narrative for its current stage after its
 * receipts changed (added, edited, removed), so MATCH / RESOLVE describe the
 * receipts as they are rather than as they were when the stage was entered.
 * Fixed copy (lib/pipeline/demo.ts), no model call; only the stages whose
 * copy reads the receipts and has no side effects. Call inside db.tx.
 * Returns true when a new stage output was written.
 */
export async function refreshExpenseNarrative(trip: Trip, actorId: string): Promise<boolean> {
  if (trip.pipeline !== "expense" || (trip.stage !== "match" && trip.stage !== "resolve")) return false;
  const stage = getStage(trip.stage as StageKey);
  if (!stage) return false;
  await runStageSafe(trip, stage, actorId, { deterministic: true });
  return true;
}

/** Human-friendly DSL shown when a whole stage's AI call fails (PRD §12 Q11). */
function stageFailureDsl(stage: StageSpec): string {
  return [
    `<safiri:card kind="warning" title="Couldn't finish ${stage.title.toLowerCase()} just now">`,
    `The planner could not finish this step. Your existing trip details are preserved. `,
    `Check the itinerary details and retry this step. `,
    `<safiri:action call="retry" label="Retry this step" />`,
    `</safiri:card>`,
  ].join("");
}

/* ============================================================ */
/* advanceTrip                                                   */
/* ============================================================ */

export interface AdvanceOpts {
  actorId?: string;
  /** UI snapshot gate: stale actions must not execute on a later screen. */
  expectedStage?: string;
  expectedApprovalRound?: number;
  note?: string;
  args?: Record<string, unknown>;
  /** confirm-plan: the traveller's reason when the cart is outside policy (also read from args.justification). */
  justification?: string;
  /** Force local demo tools and fixed stage copy even in explicit live mode. */
  deterministic?: boolean;
  /** Test mode: throw on contract violation. Default false. */
  strict?: boolean;
}

/** clarifyTrip on a trip whose brief is not waiting for an answer. */
export class NotAwaitingClarificationError extends Error {
  readonly code = "not_awaiting_clarification";
  constructor() {
    super("trip is not awaiting clarification");
    this.name = "NotAwaitingClarificationError";
  }
}

/** Stages at which the owner may refresh lapsed quotes (stages.ts REQUOTE_OPERATION). */
const REQUOTE_STAGES = new Set<StageKey>(["plan", "approve", "self-confirm", "finance-approve"]);

/**
 * The owner's "requote" operation: lapsed flight / hotel quotes are replaced
 * with the same suppliers' current offers (lib/providers/requote.ts). The
 * trip stays at its stage and no stage AI reruns; an approver then decides on
 * the refreshed cart. The approved cap is not touched: a dearer re-quote is
 * caught by the drift check before payment, as for any re-quote.
 * Throws RequoteError (no_expired_quotes / requote_unavailable).
 */
async function requoteTrip(trip: Trip, stageKey: StageKey, actorId: string): Promise<Trip> {
  if (!REQUOTE_STAGES.has(stageKey)) throw new Error(`operation "requote" not allowed on stage "${stageKey}"`);
  if (actorId !== trip.ownerId) throw new Error("actor not allowed: only the trip's owner can refresh its quotes.");
  const fromTotal = trip.totalZar;
  const changes = await requoteExpiredLegs(trip);
  if (stageKey === "plan") holdForJustification(trip);
  refreshTripPolicy(trip);
  if (stageKey !== "plan") await recordAlternatives(trip);
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: `stage:${stageKey}:requote`,
    subjectKind: "trip", subjectId: trip.id,
    payload: { stage: stageKey, fromTotalZar: fromTotal, toTotalZar: trip.totalZar, legs: changes },
  });
  trip.updatedAt = new Date().toISOString();
  return trip;
}

/** Audit action of a withdrawn request; lib/notify tells the approver who was waiting on it. */
/** Audit action: a fixture cart was not used because the party could not be staffed (round 11 Y2). */
export const SHORT_PARTY_ACTION = "trip:fixture:party-not-staffed";

export const WITHDRAW_ACTION = "trip:request:withdrawn";

/**
 * The owner's "withdraw": a request still waiting at approve or
 * finance-approve is taken back. Allowed to the trip's owner and to a person
 * holding the owner's on-behalf grant; refused (ChangeRequestError, so the
 * advance route maps it) while a change to a booked trip is pending, which
 * is decided, not withdrawn. Reservation holds (a re-approval after a price
 * change) are cancelled through the reservation provider; offer quotes are
 * not held by the simulated inventory, so nothing else needs releasing. The
 * trip is cancelled with trip.withdrawal; nothing is booked or paid.
 */
async function withdrawRequest(trip: Trip, stageKey: StageKey, actorId: string, note?: string): Promise<Trip> {
  if (stageKey !== "approve" && stageKey !== "finance-approve") throw new Error(`operation "withdraw" not allowed on stage "${stageKey}"`);
  const actor = db.state.users.find((user) => user.id === actorId);
  const delegate = Boolean(actor && actorId !== trip.ownerId && holdsGrantFrom(actor, trip.ownerId));
  if (actorId !== trip.ownerId && !delegate) {
    throw new Error("actor not allowed: only the trip's owner, or someone booking on their behalf, can withdraw the request.");
  }
  if (pendingChangeRequest(trip)) {
    throw new ChangeRequestError("This is a change to a booked trip; it waits for a decision and cannot be withdrawn.", "change_pending", 409);
  }
  const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === stageKey);
  const round = trip.approvalWorkflow?.round ?? 1;
  const reservations = getReservationProvider();
  const releasedReferences: string[] = [];
  for (const [index, leg] of trip.bookings.entries()) {
    if (!leg.reference || leg.status === "cancelled") continue;
    const result = await reservations.cancel({ tripId: trip.id, kind: leg.kind as never, reference: leg.reference, idempotencyKey: `${trip.id}:withdraw:${round}:${index}` });
    releasedReferences.push(result.reference);
    leg.status = "cancelled";
    leg.heldUntil = undefined;
  }
  const reason = typeof note === "string" && note.trim() ? note.trim().slice(0, 500) : undefined;
  const at = businessNowIso();
  trip.withdrawal = { by: actorId, at, stage: stageKey, round, approverId: step?.actorId ?? null, ...(reason ? { reason } : {}), releasedReferences };
  trip.stage = "cancelled";
  trip.status = "cancelled";
  delete trip.submissionHold;
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: WITHDRAW_ACTION,
    subjectKind: "trip", subjectId: trip.id,
    payload: { stage: stageKey, round, approverId: step?.actorId ?? null, roleLabel: step?.roleLabel ?? null, onBehalfOf: delegate ? trip.ownerId : null, ...(reason ? { reason } : {}), releasedReferences, totalZar: trip.totalZar },
  });
  trip.updatedAt = new Date().toISOString();
  return trip;
}

/**
 * When the decision the trip waits for is due (lib/org/approval-sla.ts), for
 * the owner's view: null unless the trip is at an approval gate. `dueAt` is
 * null when the organisation has set no due time.
 */
export function approvalDue(trip: Trip, now = new Date(businessNowMs())): {
  stage: "approve" | "finance-approve"; approverId: string; approverName: string | null; roleLabel: string;
  waitingSince: string; dueAt: string | null; overdue: boolean;
} | null {
  const pending = pendingApprovals(trip.orgId).find((item) => item.trip.id === trip.id);
  if (!pending) return null;
  const row = inboxItem(pending, now);
  return { stage: row.stage, approverId: row.approverId, approverName: row.approverName, roleLabel: row.roleLabel, waitingSince: row.waitingSince, dueAt: row.dueAt, overdue: row.overdue };
}

export { RequoteError, ChangeRequestError };

export async function advanceTrip(
  tripId: string,
  opKey: string,
  opts: AdvanceOpts = {},
): Promise<Trip> {
  const trip = db.state.trips.find((t) => t.id === tripId);
  if (!trip) throw new Error(`trip not found: ${tripId}`);
  const stageKey: StageKey = (trip.stage ?? "plan") as StageKey;
  if (opts.expectedStage && opts.expectedStage !== stageKey) {
    throw new Error(`operation not allowed: expected stage "${opts.expectedStage}", current stage "${stageKey}"`);
  }
  if (opts.expectedApprovalRound !== undefined && opts.expectedApprovalRound !== (trip.approvalWorkflow?.round ?? 1)) {
    throw new Error("operation not allowed: this approval request belongs to an earlier round.");
  }
  const stage = getStage(stageKey);
  if (!stage) throw new Error(`unknown stage on trip: ${stageKey}`);
  const op = operationFor(stageKey, opKey);
  if (!op) {
    throw new Error(`operation "${opKey}" not allowed on stage "${stageKey}"`);
  }
  // The owner's re-quote is not a decision: it is allowed at an approval
  // gate, to the trip's owner only, and leaves the trip at its stage.
  if (opKey === "requote") return requoteTrip(trip, stageKey, opts.actorId ?? trip.ownerId);
  // The owner takes back a request still waiting for a decision (round 10 R4).
  if (opKey === "withdraw") return withdrawRequest(trip, stageKey, opts.actorId ?? trip.ownerId, opts.note);
  // Brief changes at PLAN (round 12): close an open edit unchanged, or change explicit fields and re-plan.
  if (opKey === "keep-brief") return keepBrief(trip, opts.actorId ?? trip.ownerId);
  if (opKey === "update-brief") return updateBrief(trip, opts.actorId ?? trip.ownerId, opts.args, opts);
  // Change / cancellation of a booked trip (lib/pipeline/changes.ts): the
  // owner asks, and the approval stage's own operations decide it.
  if (CHANGE_REQUEST_OPS.has(opKey)) return openChangeRequest(trip, stageKey, opKey, opts.actorId ?? trip.ownerId, { ...(opts.args ?? {}), ...(opts.note && opts.args?.reason === undefined ? { reason: opts.note } : {}) });
  const gate = currentApprovalActor(trip);
  const actorId = opts.actorId ?? (getRuntimeMode().mode === "demo" ? gate?.actorId : undefined) ?? trip.ownerId;
  if (gate && actorId !== gate.actorId) {
    throw new Error(`actor not allowed: ${gate.actorName} (${gate.roleLabel}) must act at ${stageKey}`);
  }
  if (stageKey === "finance-approve" && !hasGateApproval(trip, "approve")) {
    throw new Error("Finance approval not allowed before department approval.");
  }
  if ((stageKey === "approve" || stageKey === "finance-approve") && pendingChangeRequest(trip)) {
    return decideChangeRequest(trip, stageKey, opKey, actorId, opts.note);
  }

  if (stageKey === "plan" && opKey === "confirm-plan" &&
      (trip.brief?.status === "needs-clarification" || !trip.destination || trip.bookings.length === 0)) {
    throw new Error("Complete the travel brief and prepare an itinerary before submitting.");
  }
  if (stageKey === "plan" && opKey === "confirm-plan" && (trip.unnamedTravellers ?? 0) > 0) {
    const n = trip.unnamedTravellers!;
    throw new ChangeRequestError(`${n === 1 ? "One traveller is" : `${n} travellers are`} still to be named. Name everyone travelling (Edit brief) before you submit.`, "travellers_unnamed", 409);
  }
  if (["approve", "finance-approve", "confirm-booking", "confirm-cart", "advance-to-distribute"].includes(opKey) &&
      (trip.bookings.length === 0 || trip.bookings.some((b) => !Number.isFinite(b.amountZar) || b.amountZar <= 0))) {
    throw new Error("A valid, non-empty itinerary is required before booking or payment.");
  }
  // Out-of-policy submissions need the traveller's reason (lib/policy). Every
  // way from PLAN to approval passes here; JustificationRequiredError leaves
  // the trip unchanged at PLAN.
  // A blocked destination (lib/policy/destinations.ts) is refused first, with
  // DestinationBlockedError; the trip stays unchanged at PLAN.
  if (stageKey === "plan" && opKey === "confirm-plan") {
    const destination = assertDestinationAllowed(trip);
    const { evaluation, justification } = assertSubmissionJustified(trip, opts.justification ?? opts.args?.justification);
    if (justification) recordJustification(trip, justification, actorId, evaluation);
    recordPolicyAtSubmission(trip);
    delete trip.submissionHold;
    // A destination that needs extra approval takes the dual route whatever the amount.
    if (destination?.level === "extra-approval" && trip.approvalWorkflow && trip.approvalWorkflow.kind !== "dual") {
      appendAudit({
        orgId: trip.orgId, actorId, actorKind: "human", action: "policy:destination:extra-approval",
        subjectKind: "trip", subjectId: trip.id,
        payload: { destination: destination.code, scope: destination.scope, requestedKind: trip.approvalWorkflow.kind, kind: "dual" },
      });
      trip.approvalWorkflow = { ...trip.approvalWorkflow, kind: "dual" };
      delete trip.approvalWorkflow.selfCapZar;
    }
    refreshTripPolicy(trip);
  }
  // The approval route and approvers are decided at submission, from the cart
  // and the organisation's settings as they are now.
  if (stageKey === "plan" && opKey === "confirm-plan") {
    resolveRouteAtSubmission(trip, actorId);
    // Approval-page data: the cheapest in-policy option per over-policy leg.
    await recordAlternatives(trip);
  }
  if (stageKey === "plan" && opKey === "confirm-plan" && approvalKind(trip) === "self") {
    await checkSelfServicePolicy(trip);
  }
  if (stageKey === "self-confirm" && opKey === "confirm-booking") {
    const eligible = await checkSelfServicePolicy(trip);
    if (!eligible) {
      trip.stage = "approve";
      trip.status = "awaiting-approval";
      await runStageSafe(trip, getStage("approve")!, actorId, opts);
      trip.updatedAt = new Date().toISOString();
      return trip;
    }
  }

  // Traveller profiles before booking (lib/pipeline/readiness.ts): the owner's
  // confirm-cart is also the retry of a trip waiting for profiles.
  if (stageKey === "search" && opKey === "confirm-cart" && checkProfilesBeforeBooking(trip, actorId) === "hold") {
    trip.updatedAt = new Date().toISOString();
    return trip;
  }

  // Apply effects.
  for (const effect of op.effects) {
    await applyEffect(effect, { trip, op, stage, actorId, note: opts.note });
  }

  // If a status change took us to a terminal state, we're done.
  if (trip.stage === "done" || trip.stage === "cancelled") {
    trip.updatedAt = new Date().toISOString();
    return trip;
  }

  await onEnterStage(trip);

  // Otherwise, run the AI for the NEW current stage.
  const nextStageKey: StageKey = (trip.stage ?? stage.nextStage) as StageKey;
  const nextStage = getStage(nextStageKey);
  if (nextStage && nextStage.key !== "done" && nextStage.key !== "cancelled") {
    await runStageSafe(trip, nextStage, actorId, {
      deterministic: opts.deterministic,
      strict: opts.strict,
    });
  }

  // Auto-cascade: AI prepares the next steps without waiting for human
  // clicks, stopping only at hard gates (approve = human required, dynamic
  // reapproval = back to approve, distribute = visual finish line).
  await autoCascade(trip, actorId, {
    deterministic: opts.deterministic,
    strict: opts.strict,
  });

  // Self-service, typed request: the traveller already reviewed the cart and
  // pressed "Confirm and book" at plan, so that click is also the booking
  // confirmation. It goes through confirm-booking with all its checks; if the
  // policy check fails there the trip goes to approval as usual.
  if (stageKey === "plan" && opKey === "confirm-plan" && trip.reviewBeforeSubmit && trip.stage === "self-confirm" &&
      currentApprovalActor(trip)?.actorId === actorId) {
    trip.updatedAt = new Date().toISOString();
    return advanceTrip(trip.id, "confirm-booking", { ...opts, actorId, expectedStage: "self-confirm" });
  }

  trip.updatedAt = new Date().toISOString();
  return trip;
}

/**
 * Side effects that fire when the trip enters a new stage. Currently:
 *   - PAY: if total exceeds approved cap by > 5%, reroute back to APPROVE
 *          with a dynamicReapprovalDeltaZar so the manager sees the diff.
 *   - BOOK: reserve every unreserved cart leg through the travel provider
 *           (lib/providers/fulfilment.ts — the same path reserve_* uses).
 *           The demo provider returns stable simulated references and a
 *           hold expiry; held inventory lapses per PRD §12 Q4 and SEARCH
 *           re-quotes on resume.
 */
async function onEnterStage(trip: Trip) {
  if (trip.stage === "pay" || trip.stage === "book") {
    const enteringPay = trip.stage === "pay";
    // A quote that lapsed before reservation goes back to SEARCH for a fresh
    // offer, the same path as a lapsed hold.
    if (!enteringPay && sweepExpiredHolds(trip, { quotes: true })) return;
    // PRD §12 Q4: before we'd charge, check the held inventory hasn't expired
    // while the trip sat at a human gate. If it has, sweepExpiredHolds reroutes
    // us back to SEARCH to re-quote — don't pay for seats we no longer hold.
    if (enteringPay && sweepExpiredHolds(trip)) return;

    const cartTotal = trip.bookings.reduce((s, b) => s + b.amountZar, 0);
    const approved = trip.approvedCapZar ?? cartTotal;
    const delta = cartTotal - approved;
    if (approved > 0 && delta > 0 && delta / approved > REAPPROVAL_THRESHOLD) {
      trip.dynamicReapprovalDeltaZar = delta;
      trip.rerouteFromPay = enteringPay;
      // New round, with the route resolved again for the new amount.
      resolveRouteForReapproval(trip);
      trip.stage = "approve";
      trip.status = "awaiting-approval";
      appendAudit({
        orgId: trip.orgId,
        actorId: "SYSTEM",
        actorKind: "system",
        action: "pipeline:reroute:reapproval",
        subjectKind: "trip",
        subjectId: trip.id,
        payload: {
          deltaZar: delta,
          deltaPct: Math.round((delta / approved) * 10000) / 10000,
          cartTotalZar: cartTotal,
          approvedCapZar: approved,
          businessAt: businessNowIso(),
        },
      });
      return;
    }
    if (enteringPay) {
      assertBookingAuthorised(trip);
      return;
    }
  }

  if (trip.stage === "book") {
    const assigned = (await reserveBookings(trip)).length;
    if (assigned > 0) {
      const holdTtlMs = getReservationProvider().holdTtlMs;
      appendAudit({
        orgId: trip.orgId,
        actorId: "SYSTEM",
        actorKind: "system",
        action: "pipeline:book:hold-references",
        subjectKind: "trip",
        subjectId: trip.id,
        payload: { count: assigned, holdTtlHours: holdTtlMs === undefined ? undefined : holdTtlMs / 3_600_000 },
      });
    }
  }
}

/**
 * PRD §12 Q4 — release held inventory that expired while the trip waited at a
 * human gate. The realistic window: a price delta rerouted PAY → APPROVE, the
 * approval chain (manager → director → CFO) took two days, and the Amadeus
 * holds stamped at BOOK timed out. On resume we don't want to charge for seats
 * we no longer hold, so we release them and bounce back to SEARCH for a fresh
 * quote. With `quotes`, an unreserved leg whose offer quote has lapsed
 * (quoteExpiresAt) also goes back to SEARCH, before anything is reserved.
 * The approved cap is untouched; a re-quote above it is caught by the usual
 * drift and re-approval checks. Returns true if it rerouted (caller should
 * bail out of onEnterStage).
 */
function sweepExpiredHolds(trip: Trip, opts: { quotes?: boolean } = {}): boolean {
  const now = providerNowMs();
  const expired = trip.bookings.filter(
    (b) => b.status === "held" && b.heldUntil && Date.parse(b.heldUntil) < now,
  );
  const staleQuotes = opts.quotes
    ? trip.bookings.filter((b) => needsReservation(b) && b.quoteExpiresAt && Date.parse(b.quoteExpiresAt) <= now)
    : [];
  if (expired.length === 0 && staleQuotes.length === 0) return false;

  for (const b of expired) {
    b.status = "draft";
    b.reference = undefined;
    b.heldUntil = undefined;
  }
  if (expired.length > 0) trip.holdsExpired = true;
  trip.stage = "search";
  trip.status = "approved";
  appendAudit({
    orgId: trip.orgId,
    actorId: "SYSTEM",
    actorKind: "system",
    action: expired.length > 0 ? "pipeline:holds:expired-requote" : "pipeline:quotes:expired-requote",
    subjectKind: "trip",
    subjectId: trip.id,
    payload: {
      releasedCount: expired.length,
      kinds: expired.map((b) => b.kind),
      ...(staleQuotes.length > 0
        ? { expiredQuotes: staleQuotes.map((b) => ({ kind: b.kind, offerId: b.offerId, quoteExpiresAt: b.quoteExpiresAt })) }
        : {}),
    },
  });
  return true;
}

/**
 * After a human-triggered advance, see how much further the AI can take the
 * trip without human input. The vision is "AI 都干好了，人走一遍确认": by
 * the time the human lands on a page, the next 2-3 stages are already
 * prepared.
 *
 * Soft auto-advance:
 *   search → book   (cart populated)
 *   book   → pay    (PNRs assigned by onEnterStage)
 *   pay    → distribute (no reapproval delta)
 *
 * Hard stops (cascade exits):
 *   approve        — only a human can grant approval
 *   dynamic delta  — onEnterStage:pay rerouted us back to approve
 *   distribute     → done once the itinerary is delivered, when
 *                    AUTO_CLOSE_DELIVERED is on and distributeNeedsPerson()
 *                    names no reason to wait (otherwise "Finish booking")
 *   done/cancelled — terminal
 */
async function autoCascade(
  trip: Trip,
  actorId: string,
  opts: { deterministic?: boolean; strict?: boolean },
) {
  let safety = 6;
  while (safety-- > 0) {
    const decision = decideAutoCascade(trip);
    if (!decision.advance) break;

    const stageKey = trip.stage as StageKey;
    const stage = getStage(stageKey);
    const op = stage && operationFor(stageKey, decision.opKey);
    if (!stage || !op) break;
    if (stageKey === "search" && decision.opKey === "confirm-cart" && checkProfilesBeforeBooking(trip, "SYSTEM") === "hold") break;

    appendAudit({
      orgId: trip.orgId,
      actorId: "SYSTEM",
      actorKind: "system",
      action: `pipeline:auto-cascade:${stageKey}:${decision.opKey}`,
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { from: stageKey, opKey: decision.opKey },
    });

    for (const effect of op.effects) {
      await applyEffect(effect, { trip, op, stage, actorId, note: "auto-cascade" });
    }

    if (trip.stage === "done" || trip.stage === "cancelled") break;

    await onEnterStage(trip);

    // onEnterStage may have rerouted us (e.g. pay→approve on reapproval).
    // In that case we stop — approve is a hard gate.
    if (["approve", "self-confirm", "finance-approve"].includes(trip.stage ?? "")) break;

    const nextStage = getStage(trip.stage as StageKey);
    if (nextStage && nextStage.key !== "done" && nextStage.key !== "cancelled") {
      await runStageSafe(trip, nextStage, actorId, opts);
    }
  }
}

/**
 * Close a delivered booking (distribute → done) without the "Mark as
 * complete" click (walkthrough P10, on since round 10). A trip still stops at
 * distribute when distributeNeedsPerson() names a reason.
 */
export const AUTO_CLOSE_DELIVERED = true;

/**
 * Why a delivered booking must wait for a person instead of closing by
 * itself (null when nothing does): the itinerary was not delivered (the
 * distribute stage did not produce a valid result), or a change or
 * cancellation request is open. Profile gaps kept as trip.profileWarning do
 * not hold it: closing the booking does not fix a profile, and the warning
 * stays on the trip after it is done.
 */
export function distributeNeedsPerson(trip: Trip): "not-delivered" | "change-pending" | null {
  const output = [...(trip.stageOutputs ?? [])].reverse().find((o) => o.stage === "distribute");
  if (!output || !output.contractOk) return "not-delivered";
  if (trip.changeRequests?.some((request) => request.status === "pending")) return "change-pending";
  return null;
}

/** How far the live SEARCH cart has drifted from the approved estimate. */
function cartDriftFromApproved(trip: Trip): number {
  const cartTotal = trip.bookings.reduce((s, b) => s + b.amountZar, 0);
  const approved = trip.approvedCapZar ?? cartTotal;
  if (approved <= 0) return 0;
  return Math.abs(cartTotal - approved) / approved;
}

function decideAutoCascade(
  trip: Trip,
): { advance: boolean; opKey: string } {
  switch (trip.stage) {
    case "search":
      // Cart proposed by PLAN / refined by SEARCH. Fast-forward past
      // confirm-cart ONLY if the cart still matches what was approved (the
      // human already OK'd that number). Any real drift stops the cascade so
      // the traveller eyeballs the actual itinerary once. (PRD §12 Q2)
      if (trip.bookings.length === 0) {
        return { advance: false, opKey: "" };
      }
      if (cartDriftFromApproved(trip) < CONFIRM_CART_SOFT_THRESHOLD) {
        return { advance: true, opKey: "confirm-cart" };
      }
      return { advance: false, opKey: "" };

    case "book":
      // PNRs already assigned by onEnterStage("book"). Advance to PAY.
      return { advance: true, opKey: "advance-to-pay" };

    case "pay":
      // If onEnterStage flagged a reapproval delta, we'd already be back at
      // approve (cascade loop breaks). So if we're here, no reapproval needed.
      if (trip.dynamicReapprovalDeltaZar && trip.dynamicReapprovalDeltaZar > 0) {
        return { advance: false, opKey: "" };
      }
      return { advance: true, opKey: "advance-to-distribute" };

    case "distribute":
      // The itinerary went out: with AUTO_CLOSE_DELIVERED the booking closes
      // by itself unless a person has something to do first.
      return AUTO_CLOSE_DELIVERED && !distributeNeedsPerson(trip) ? { advance: true, opKey: "finish" } : { advance: false, opKey: "" };

    default:
      // approve / plan / expense stages / done / cancelled —
      // all are hard gates or terminal. No auto-advance.
      return { advance: false, opKey: "" };
  }
}

/* ============================================================ */
/* runStageAI                                                    */
/* ============================================================ */

export interface RunStageOpts {
  /** Run the local demo tools and fixed stage copy without calling GLM. */
  deterministic?: boolean;
  /** If true (test/dev mode), throw ContractViolationError on bad AI output
   *  so we can debug prompts. If false (production / user-facing): record
   *  violation, set contractOk=false, but keep the trip advancing so the
   *  human view stays usable. AI is purely additive. */
  strict?: boolean;
}

export async function runStageAI(
  trip: Trip,
  stage: StageSpec,
  actorId: string,
  opts: RunStageOpts = {},
): Promise<StageOutput> {
  const startedAt = Date.now();
  const useDeterministic = opts.deterministic || !getGLM();

  let dsl: string;
  let toolCalls: AiToolCall[] = [];

  if (useDeterministic) {
    const result = await runDemoStage(trip, stage, actorId);
    dsl = result.dsl;
    toolCalls = result.toolCalls;
  } else {
    const glm = getGLM()!;
    const ctx = materialiseContext(trip);
    const systemPrompt = composeSystem(stage, ctx);
    const userMessage = composeUser(stage, ctx);

    appendAudit({
      orgId: trip.orgId,
      actorId: stage.persona,
      actorKind: "ai",
      action: `ai:stage:start:${stage.key}`,
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { tools: stage.allowedTools },
    });

    const res = await runAgentWith(glm, {
      actorId,
      tripId: trip.id,
      prompt: userMessage,
      scenario: {
        scenario: `stage:${stage.key}`,
        system: systemPrompt,
        tools: stage.allowedTools,
        temperature: 0.4,
        max_tokens: 1500,
        maxSteps: stage.maxToolLoops,
      },
    });
    dsl = res.dsl;
    toolCalls = res.toolCalls;
  }

  const nodes = parseDSL(dsl);
  const check = validateAgainstContract(nodes, stage.outputContract);
  const durationMs = Date.now() - startedAt;

  const snapshot: StageOutput = {
    stage: stage.key,
    dsl,
    nodes: nodes as unknown,
    toolCalls,
    contractOk: check.ok,
    ranAt: new Date().toISOString(),
    durationMs,
  };
  trip.stageOutputs = trip.stageOutputs ?? [];
  trip.stageOutputs.push(snapshot);

  appendAudit({
    orgId: trip.orgId,
    actorId: stage.persona,
    actorKind: "ai",
    action: `ai:stage:done:${stage.key}`,
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { contractOk: check.ok, toolCount: toolCalls.length, durationMs },
  });

  if (!check.ok) {
    appendAudit({
      orgId: trip.orgId,
      actorId: stage.persona,
      actorKind: "ai",
      action: `ai:stage:contract-violation`,
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { ...check },
    });
    // Strict mode (tests / dev) — throw so the prompt can be debugged.
    // Production / user-facing: keep going. The human view doesn't depend on
    // AI's narrative being correct.
    if (opts.strict) throw new ContractViolationError(stage.key, check);
  }

  return snapshot;
}

/* ============================================================ */
/* effects                                                       */
/* ============================================================ */

async function applyEffect(
  effect: EffectSpec,
  ctx: { trip: Trip; op: OperationSpec; stage: StageSpec; actorId: string; note?: string },
) {
  const { trip, op, stage, actorId, note } = ctx;
  switch (effect.kind) {
    case "advance":
      // The effect that moves us to the next stage. nextStage is read from
      // set-trip-stage effects above; if none provided, fall back to spec.
      if (!trip.stage || trip.stage === stage.key) {
        trip.stage = stage.nextStage as TripStage;
      }
      return;

    case "set-trip-status":
      trip.status = effect.status;
      return;

    case "requote-offers":
      // Applied by requoteTrip, which owns the owner check and the audit.
      return;

    case "withdraw-request":
      // Applied by withdrawRequest, which owns the owner check and the audit.
      return;

    case "change-request":
      // Applied by openChangeRequest (lib/pipeline/changes.ts).
      return;

    case "set-trip-stage": {
      // Re-approval short-circuit: if the manager just re-approved a price
      // delta and the approve op tries to send us back to Search, skip Search
      // and Book (cart hasn't changed since last review) and jump straight to
      // Pay. We detect re-approval via the presence of a previous "pay" stage
      // output on this trip.
      let targetStage = effect.stage;
      if (stage.key === "plan" && effect.stage === "approve" && approvalKind(trip) === "self") targetStage = "self-confirm";
      if (stage.key === "approve" && effect.stage === "search" && approvalKind(trip) === "dual") targetStage = "finance-approve";
      if (targetStage === "search" && trip.rerouteFromPay) {
        targetStage = "pay";
        trip.rerouteFromPay = false;
        appendAudit({
          orgId: trip.orgId,
          actorId: "SYSTEM",
          actorKind: "system",
          action: "pipeline:reapproval:short-circuit",
          subjectKind: "trip",
          subjectId: trip.id,
          payload: { skipped: ["search", "book"], targetStage: "pay" },
        });
      }
      // Expense review: nothing may stay pending or waiting for the employee.
      if (stage.key === "match" && targetStage === "resolve") assertClaimHasReceipts(trip);
      if (stage.key === "resolve" && targetStage === "vat-batch") assertClaimReviewed(trip);
      trip.stage = targetStage as TripStage;
      // When the trip enters a new stage, also bump status to that stage's
      // tripStatusOnEnter — keeps trip.status in sync with the pipeline.
      // EXCEPT for terminal stages (done/cancelled): their status is set
      // explicitly by a preceding set-trip-status effect; we don't override.
      if (targetStage !== "done" && targetStage !== "cancelled") {
        const nextSpec = getStage(targetStage as StageKey);
        if (nextSpec) trip.status = nextSpec.tripStatusOnEnter;
      }
      return;
    }

    case "append-approval": {
      const hint = stage.key === "approve" && approvalKind(trip) === "dual" ? "dept-head" : effect.approverHint;
      const approverId = currentApprovalActor(trip)?.actorId ?? resolveApprover(trip, hint);
      trip.approvals.push({
        stepId: trip.approvalWorkflow ? stage.key : `stage-${stage.key}`,
        ...(trip.approvalWorkflow ? { round: trip.approvalWorkflow.round ?? 1 } : {}),
        approverId,
        decision: effect.decision,
        note,
        decidedAt: businessNowIso(),
      });
      appendAudit({
        orgId: trip.orgId,
        actorId: approverId,
        actorKind: effect.decision === "auto" ? "ai" : "human",
        action: `approval:${effect.decision}:${hint}`,
        subjectKind: "trip",
        subjectId: trip.id,
        payload: { stage: stage.key, opKey: op.key, note },
      });
      // When the approver approves, lock the approved cap.
      const finalGate = !(stage.key === "approve" && approvalKind(trip) === "dual");
      if (finalGate && (effect.decision === "approve" || effect.decision === "approve-with-note" || effect.decision === "auto")) {
        const sum = trip.bookings.reduce((s, b) => s + b.amountZar, 0);
        trip.approvedCapZar = sum || trip.totalZar;
        // Clear any prior re-approval delta now that this round is approved.
        trip.dynamicReapprovalDeltaZar = undefined;
      }
      return;
    }

    case "audit":
      appendAudit({
        orgId: trip.orgId,
        actorId,
        actorKind: "human",
        action: effect.action,
        subjectKind: "trip",
        subjectId: trip.id,
        // Business time of the step (lib/pipeline/clock.ts); the entry's own `at` is the real clock.
        payload: { stage: stage.key, opKey: op.key, businessAt: businessNowIso() },
      });
      return;

    case "resolve-receipt": {
      // The stage's Business / Personal choice is a finance decision on the
      // named receipt, through the same exception queue as the API.
      const receipt = db.state.receipts.find(
        (r) => r.tripId === trip.id && r.vendor.includes(effect.vendorContains),
      );
      if (!receipt || receipt.resolution) return;
      const open = receipt.review ? OPEN_STATES.has(receipt.review.state) : receipt.status === "flag";
      if (!open) return;
      if (getAuthMode() === "required") {
        const actor = db.state.users.find((user) => user.id === actorId);
        if (!actor || !["finance", "admin"].includes(actor.role) || actor.id === trip.ownerId) {
          throw new Error("actor not allowed: only finance can decide flagged receipts, and not on their own claim.");
        }
      }
      decideReceipt(receipt, effect.resolution === "business" ? "approve" : "reject", actorId);
      return;
    }

    case "set-payment": {
      // Same payment path as the charge_card tool; it keeps an existing
      // payment record, so a charge made earlier is never repeated.
      if (effect.status === "paid") await settleTripPayment(trip);
      else assertBookingAuthorised(trip);
      appendAudit({
        orgId: trip.orgId,
        actorId,
        actorKind: "human",
        action: `payment:${effect.status}`,
        subjectKind: "trip",
        subjectId: trip.id,
        payload: { reference: trip.paymentRecord?.reference, chargedZar: trip.paymentRecord?.chargedZar },
      });
      return;
    }

    case "set-dynamic-reapproval":
      trip.dynamicReapprovalDeltaZar = effect.deltaZar;
      return;
  }
}

/* ============================================================ */
/* Helpers                                                       */
/* ============================================================ */

/** Policy automation authorises only a single traveller within the explicit
 * self-service allowance; the human still has a separate booking decision.
 */
async function checkSelfServicePolicy(trip: Trip): Promise<boolean> {
  const cap = selfServiceCapFor(trip);
  const total = trip.bookings.reduce((sum, booking) => sum + booking.amountZar, 0);
  const allEconomy = trip.bookings.filter((booking) => booking.kind === "flight").every((booking) => {
    const segments = Array.isArray(booking.metadata.segments) ? booking.metadata.segments as Array<Record<string, unknown>> : [];
    return [booking.metadata, ...segments].every((metadata) => [metadata.class, metadata.cabin].every((cabin) => cabin === undefined || cabin === "eco"));
  });
  const cabin = allEconomy ? "eco" : "biz";
  const result = await callTool("evaluate_policy", { travellerId: trip.ownerId, costCentreId: trip.costCentreId, totalZar: total, paxCount: partySize(trip), cabin }, { actorId: "Approval-01", tripId: trip.id });
  const policy = result.result as { overallVerdict?: string } | undefined;
  const eligible = result.ok && policy?.overallVerdict === "pass" && total > 0 && total <= cap && partySize(trip) === 1 && cabin === "eco";
  trip.totalZar = total;
  if (!eligible) {
    trip.approvalWorkflow = createApprovalWorkflow(trip, "single");
    auditDelegations(trip, "Approval-01");
    appendAudit({ orgId: trip.orgId, actorId: "Approval-01", actorKind: "ai", action: "approval:self-service:escalated", subjectKind: "trip", subjectId: trip.id, payload: { totalZar: total, selfCapZar: cap, businessAt: businessNowIso() } });
    return false;
  }
  if (!hasGateApproval(trip, "policy-auto")) {
    trip.approvals.push({ stepId: "policy-auto", round: trip.approvalWorkflow?.round ?? 1, approverId: "Approval-01", decision: "auto", note: `Within the R ${cap} self-service allowance and configured policy. Traveller confirmation is still required.`, decidedAt: businessNowIso() });
    appendAudit({ orgId: trip.orgId, actorId: "Approval-01", actorKind: "ai", action: "approval:auto:self-service", subjectKind: "trip", subjectId: trip.id, payload: { totalZar: total, selfCapZar: cap, businessAt: businessNowIso() } });
  }
  trip.approvedCapZar = total;
  return true;
}

function resolveInitiator(initiatorId?: string): User | undefined {
  if (initiatorId) {
    const u = db.state.users.find((x) => x.id === initiatorId);
    if (u) return u;
  }
  return db.state.users.find((u) => u.id === "USR-sipho") ?? db.state.users[0];
}

/**
 * Approver for a trip saved without an approval workflow record. Roles come
 * from the organisation's approval settings; an unresolvable role throws
 * ApprovalRoutingError instead of naming a fixed person.
 */
function resolveApprover(
  trip: Trip,
  hint: "self" | "manager" | "dept-head" | "cfo" | "ai",
): string {
  if (hint === "ai") return "Approval-01";
  if (hint === "self") return trip.ownerId;
  return approverForRole(requireTripOwner(trip), hint).id;
}

interface StageContext {
  trip: Trip;
  initiator: User | null;
  costCentre: ReturnType<typeof findCostCentre>;
  travellers: User[];
}

function materialiseContext(trip: Trip): StageContext {
  const initiator = db.state.users.find((u) => u.id === trip.ownerId) ?? null;
  const costCentre = findCostCentre(trip.costCentreId, trip.id);
  const travellers = trip.travellerIds
    .map((id) => db.state.users.find((u) => u.id === id))
    .filter((u): u is User => Boolean(u));
  return { trip, initiator, costCentre, travellers };
}

function findCostCentre(id: string, tripId?: string) {
  const cc = db.state.costCentres.find((c) => c.id === id);
  if (!cc) return null;
  const position = budgetPosition(cc, { excludeTripId: tripId });
  return {
    ...cc,
    spentZarFy: position.spentZar,
    committedZarFy: position.committedZar,
    remainingZarFy: position.remainingZar,
  };
}

function composeSystem(stage: StageSpec, ctx: StageContext): string {
  const persona = personas[stage.persona] ?? "";
  const filled = interpolate(stage.promptTemplate, {
    "trip.id": ctx.trip.id,
    "trip.destination": ctx.trip.destination,
    "trip.totalZar": String(ctx.trip.totalZar),
    "trip": JSON.stringify({
      id: ctx.trip.id,
      destination: ctx.trip.destination,
      stage: ctx.trip.stage,
      totalZar: ctx.trip.totalZar,
      approvedCapZar: ctx.trip.approvedCapZar,
      bookings: ctx.trip.bookings.length,
      travellerCount: partySize(ctx.trip),
    }),
    "initiator": ctx.initiator ? `${ctx.initiator.firstName} ${ctx.initiator.lastName}` : "unknown",
    "costCentre.remainingZarFy": ctx.costCentre ? String(ctx.costCentre.remainingZarFy) : "0",
  });
  return [persona, safiriDslPrimer, filled].filter(Boolean).join("\n\n");
}

function composeUser(stage: StageSpec, ctx: StageContext): string {
  const parts: string[] = [];
  parts.push(`Stage: ${stage.key} (${stage.title})`);
  parts.push(`Trip context:`);
  const originCity = resolveCity(ctx.trip.origin);
  const destCity = resolveCity(ctx.trip.destination);
  const startMs = Date.parse(ctx.trip.startDate);
  const endMs = Date.parse(ctx.trip.endDate);
  const nights = Number.isFinite(startMs) && Number.isFinite(endMs)
    ? Math.max(0, Math.ceil((endMs - startMs) / 86400000))
    : 0;
  parts.push(
    JSON.stringify(
      {
        trip: {
          id: ctx.trip.id,
          initialPrompt: ctx.trip.initialPrompt,
          origin: ctx.trip.origin,
          originIata: originCity?.iata,
          destination: ctx.trip.destination,
          destinationIata: destCity?.iata,
          startDate: ctx.trip.startDate,
          endDate: ctx.trip.endDate,
          nights,
          travellerIds: ctx.trip.travellerIds,
          paxCount: partySize(ctx.trip),
          costCentreId: ctx.trip.costCentreId,
          status: ctx.trip.status,
          totalZar: ctx.trip.totalZar,
          approvedCapZar: ctx.trip.approvedCapZar,
          dynamicReapprovalDeltaZar: ctx.trip.dynamicReapprovalDeltaZar,
          brief: ctx.trip.brief,
          bookings: ctx.trip.bookings,
          approvals: ctx.trip.approvals,
        },
        initiator: ctx.initiator && {
          id: ctx.initiator.id,
          name: `${ctx.initiator.firstName} ${ctx.initiator.lastName}`,
          tier: ctx.initiator.tier,
          department: ctx.initiator.department,
          managerId: ctx.initiator.managerId,
        },
        costCentre: ctx.costCentre,
        travellerCount: ctx.travellers.length,
      },
      null,
      2,
    ),
  );
  parts.push(
    `\nNow do your work for this stage. Call tools to read live data; output SafiriDSL that meets the contract.`,
  );
  return parts.join("\n");
}

function interpolate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{([\w.]+)\}\}/g, (_m, k) => vars[k] ?? `{{${k}}}`);
}

/* ============================================================ */
/** Sample receipts follow the expense trip's dates; these are not supplier documents. */
function seedJoburgReceipts(trip: Trip) {
  for (const receipt of sampleExpenseReceipts(trip)) {
    db.state.receipts.push({ ...receipt, id: newId("RCPT"), tripId: trip.id });
  }
  // Rules decide which receipts need finance; the rest pass with their VAT claim.
  screenClaim(trip, "Reconcile-03");
  syncExpenseTotal(trip);
}

/* Re-exports for the API routes. */
export { ContractViolationError, getStage, operationFor, pipelineForStage };
export type { Trip, StageSpec, StageKey };
