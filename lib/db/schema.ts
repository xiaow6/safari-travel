/**
 * Safiri AI data model — Spec v0.4 §6 entities, typed.
 *
 * The shape here is what would map onto Postgres tables in production.
 * For v1 we keep an in-memory store with JSON persistence (lib/db/store.ts);
 * the swap to Drizzle + Neon (af-south-1) is a one-shot replacement of
 * the store implementation behind the same API.
 */

import type { PolicyOutcome, PolicyRuleId, PolicyRuleResult } from "../policy/rules";
import type { AllowanceDetails, AllowanceSettings, ExpenseRulesConfig, InvoiceDetails, ReceiptFileMeta, ReceiptReview } from "../expenses/types";
import type { ApprovalSlaSettings, ApproverAbsence, StepDelegation } from "../org/types";

export type Tier = 1 | 2 | 3 | 4 | 5;
export type Role =
  | "employee"
  | "manager"
  | "director"
  | "executive"
  | "travel_manager"
  | "finance"
  | "admin";

export interface Organization {
  id: string;
  /** Display name, as people of the organisation see it (lib/org/identity.ts). */
  name: string;
  /** Home country. */
  country: "ZA" | "NG" | "KE" | "EG" | "MA";
  /** Short name for tight places (header, e-mail subjects). Missing means the name is used. */
  shortName?: string;
  /** IATA city code a person's trips start from when they have no base city of their own. Missing means none. */
  defaultBaseCity?: string;
  /**
   * Who may sign in with a password (lib/auth/oidc/policy.ts). "allowed" (also
   * when missing): everyone with a password. "administrators": administrators
   * only, everyone else uses single sign-on. "off": nobody; single sign-on only.
   * The last two need single sign-on configured.
   */
  passwordSignIn?: "allowed" | "administrators" | "off";
  passwordSignInUpdatedAt?: string;
  passwordSignInUpdatedBy?: string;
  /** First month (1–12) of the financial year; cost centre budgets run over it (lib/org/financial-year.ts). Missing means January. */
  financialYearStartMonth?: number;
  /** Last save of name, short name, home country or default base city (lost-update guard). Missing on older records. */
  identityUpdatedAt?: string;
  identityUpdatedBy?: string;
  bbeeRating?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** Who decides booking approvals. Missing on records created before it existed. */
  approvalPolicy?: OrgApprovalPolicy;
  /** Expense audit rule settings (lib/expenses/config.ts). Missing means rule defaults. */
  expenseRules?: ExpenseRulesConfig;
  /** Per diem and mileage rates (lib/expenses/allowances.ts). Missing means none configured. */
  allowances?: AllowanceSettings;
  /** How long an approval may wait, in working hours (lib/org/approval-sla.ts). Missing means no due time. */
  approvalSla?: ApprovalSlaSettings;
  /** Approvers' periods away and their stand-ins (lib/org/out-of-office.ts). Missing means none. */
  approverAbsences?: ApproverAbsence[];
  /** Nightly hotel caps by city and season (lib/policy/hotel-caps.ts). Missing means no caps. */
  hotelCaps?: HotelCapPolicy;
  /** Destinations that are blocked, need extra approval or carry an advisory (Navan R13). Missing means none. */
  restrictedDestinations?: RestrictedDestinationPolicy;
  /** Whether traveller profiles must be complete before booking (lib/pipeline/readiness.ts). Missing means off. */
  profileRequirement?: ProfileRequirementPolicy;
  /** Reference exchange rates kept by an administrator (lib/expenses/fx-rates.ts). Missing means none. */
  referenceRates?: ReferenceRateTable;
  /** How far an issued price may exceed the approved one before the approver decides (lib/org/fulfilment.ts). Missing means 5 % or R 500. */
  fulfilmentTolerance?: FulfilmentTolerance;
  /** Notes pilot users sent from the app (lib/org/feedback.ts), newest last. Missing means none. */
  feedback?: FeedbackNote[];
  /** Daily e-mail to approvers of what waits for them (lib/org/digest.ts). Missing means off. */
  approvalDigest?: ApprovalDigestSettings;
}

/** An increase above either limit goes back to the approver before the item can be issued. */
export interface FulfilmentTolerance {
  percent: number;
  zar: number;
  updatedAt: string;
  updatedBy: string;
}

export interface FeedbackNote {
  id: string;
  userId: string;
  /** The page the person was on (an app page id or path, as the client sends it). */
  page: string;
  text: string;
  tripId?: string;
  at: string;
  handledAt?: string;
  handledBy?: string;
  handledNote?: string;
}

export interface ApprovalDigestSettings {
  enabled: boolean;
  /** Local hour (Africa/Johannesburg) from which the day's digest is sent, 0–23. */
  hour: number;
  updatedAt: string;
  updatedBy: string;
}

/** Rand per one unit of a foreign currency on a date, as an administrator entered it. */
export interface ReferenceRate {
  currency: string;
  /** YYYY-MM-DD the rate applies to. */
  date: string;
  zarPerUnit: number;
  note?: string;
  enteredBy: string;
  enteredAt: string;
}

export interface ReferenceRateTable {
  rates: ReferenceRate[];
  updatedAt: string;
  updatedBy: string;
}

/** How a foreign-currency receipt's rand amount was arrived at. */
export interface ReceiptFx {
  /** "table": computed from the reference rate; "typed": the person typed the rand amount. */
  source: "table" | "typed";
  /** Rand per unit used: the table's, or the typed amount divided by the original amount. */
  rate: number;
  /** Date of the table rate used; for a typed amount, the receipt date. */
  rateDate: string;
  /** The table's rate for that date, when it had one (beside a typed amount, for comparison). */
  tableRate: number | null;
  tableRateDate: string | null;
}

export interface ProfileRequirementPolicy {
  /** On: with real sign-in a trip waits before booking until every traveller's profile is complete. */
  requireCompleteBeforeBooking: boolean;
  updatedAt: string;
  updatedBy: string;
}

/** A traveller whose profile a booking still needs; field names only, never values. */
export interface ProfileGapEntry {
  travellerId: string;
  name: string;
  /** lib/profile MissingItem values: legal-name, travel-document, document-expired, date-of-birth, nationality. */
  missing: string[];
}

/**
 * Restricted destinations (Navan study R13). A row names an IATA city code
 * (3 letters) or an ISO country code (2 letters); a city row wins over its
 * country's row. "blocked": submission is refused. "extra-approval": the
 * route becomes dual approval whatever the amount. "advisory": no
 * restriction, only the note and advisory are shown.
 */
export interface RestrictedDestinationPolicy {
  destinations: RestrictedDestination[];
  updatedAt?: string;
  updatedBy?: string;
}

export type RestrictedDestinationLevel = "blocked" | "extra-approval" | "advisory";

export interface RestrictedDestination {
  code: string;
  level: RestrictedDestinationLevel;
  /** Shown to the traveller and the approver. */
  note: string;
  /** Optional practical advice, e.g. "confirm the hotel has backup power". */
  advisory: string | null;
}

/** The restricted-destination row that applies to a trip or offer. */
export interface DestinationNotice {
  /** The row's code (city or country). */
  code: string;
  scope: "city" | "country";
  level: RestrictedDestinationLevel;
  note: string;
  advisory: string | null;
  /** The destination it was matched for. */
  city: string | null;
  country: string | null;
}

/**
 * Hotel caps in ZAR per room per night (Navan study R4). A night's cap is the
 * city's cap for the season that night falls in, else the city's standard
 * cap, else `defaultNightlyCapZar`; null everywhere means no cap for it.
 */
export interface HotelCapPolicy {
  /** Fallback for cities without their own cap. */
  defaultNightlyCapZar: number | null;
  /** Named date ranges, by month-day; a range may wrap the year end. */
  seasons: HotelCapSeason[];
  /** One row per city (IATA city code), caps by season id; "standard" is the off-season cap. */
  cities: HotelCapCity[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface HotelCapSeason {
  /** Lower-case id, e.g. "peak". "standard" is reserved. */
  id: string;
  label: string;
  /** Inclusive month-day range, "MM-DD". */
  from: string;
  to: string;
}

export interface HotelCapCity {
  /** IATA city code, e.g. CPT. */
  city: string;
  /** Season id or "standard" → ZAR per room-night; null = no city cap for that season. */
  caps: Record<string, number | null>;
}

/**
 * Organisation-level approval routing. The direct manager always comes from
 * User.managerId; everything else is read from here. A null approver means
 * "not configured": routes that need it are refused, never redirected.
 */
export interface OrgApprovalPolicy {
  /** Approves single-step trips for travellers with no managerId (e.g. executives). */
  noManagerApproverId: string | null;
  /** First decision of two-step approval, unless departmentHeads names one for the traveller's department. */
  departmentHeadId: string | null;
  /** Per-department override of departmentHeadId, keyed by User.department. */
  departmentHeads: Record<string, string>;
  /** Second decision of two-step approval (CFO / finance lead). */
  financeApproverId: string | null;
  /** Self-service allowance: cart total at or below this may skip human approval. */
  selfServiceCapZar: number;
  /**
   * A trip that would otherwise get single approval needs two decisions when
   * any configured trigger matches (null = trigger off). A trip may also ask
   * for two-step approval explicitly.
   */
  dualApproval: { minTotalZar: number | null; minTravellers: number | null };
  updatedAt?: string;
  updatedBy?: string;
}

export interface LegalEntity {
  id: string;
  orgId: string;
  name: string;
  taxNumber: string;
  vatRegistered: boolean;
}

export interface OnBehalfGrant {
  id: string;
  granteeId: string; // user who can book on behalf
  grantorId: string; // user for whom they can book
  validUntil: string; // ISO date
}

export interface User {
  id: string;
  orgId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  tier: Tier;
  costCentreId: string;
  managerId?: string;
  bbeeLevel?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  passportEnc?: string; // encrypted blob (mock)
  onBehalfGrants?: OnBehalfGrant[];
  department: string;
  /** IATA city code the person usually travels from (e.g. "JNB"); set by an administrator. Missing means the organisation's default base city. */
  baseCity?: string;
  /** Granted by an administrator: may record the real tickets and vouchers of booked trips (lib/org/fulfilment.ts). */
  travelDesk?: { grantedBy: string; grantedAt: string };
  salaryBand?: string;
  /** Set by an administrator: no sign-in, no new approvals; history is kept. */
  deactivatedAt?: string;
  /**
   * Traveller profile (lib/profile). Read and written only through
   * lib/profile: protected fields hold AES-256-GCM envelopes, never plaintext.
   */
  profile?: TravellerProfile;
  /** Non-sensitive interface preferences (lib/profile/preferences.ts). */
  preferences?: UserPreferences;
}

/** Interface state that follows the person between browsers. Nothing sensitive. */
export interface UserPreferences {
  /** First sign-in checklist, per role (a role change shows that role's list). */
  firstRun?: Partial<Record<Role, { dismissed: boolean; opened: string[]; updatedAt: string }>>;
}

/** Envelope "sfe1.<keyId>.<iv>.<ciphertext>.<tag>" (lib/profile/crypto.ts). */
export type EncryptedField = string;

export type TravelDocumentType = "passport" | "national-id";
export type SeatPreference = "window" | "aisle" | "no-preference";
export type MealPreference = "none" | "vegetarian" | "vegan" | "halal" | "kosher" | "gluten-free" | "diabetic" | "other";

export interface TravellerProfile {
  /** Names exactly as printed on the travel document. */
  legalGivenNames?: string;
  legalSurname?: string;
  document?: {
    type: TravelDocumentType;
    /** Issuing country, ISO 3166-1 alpha-3. */
    country: string;
    /** YYYY-MM-DD */
    expiresOn: string;
    /** Protected. */
    numberEnc: EncryptedField;
    /** Last four characters, kept in clear for the masked display only. */
    numberLast4: string;
  };
  /** Protected: YYYY-MM-DD. */
  dateOfBirthEnc?: EncryptedField;
  /** ISO 3166-1 alpha-3. */
  nationality?: string;
  /** E.164, e.g. +27821234567. */
  mobile?: string;
  /** Protected: JSON { name, relationship, phone }. */
  emergencyContactEnc?: EncryptedField;
  seatPreference?: SeatPreference;
  mealPreference?: MealPreference;
  /** Airline IATA code → membership number. */
  frequentFlyer?: Array<{ airline: string; number: string }>;
  /** Privacy notice the person accepted before protected fields were stored. */
  consent?: { noticeVersion: string; acceptedAt: string; withdrawnAt?: string };
  protectedErasedAt?: string;
  updatedAt?: string;
}

export interface CostCentre {
  id: string;
  orgId: string;
  legalEntityId: string;
  code: string;
  ownerId: string;
  budgetZarFy: number;
  /**
   * Stored estimate from the seed and older records; NOT spend. The spend an
   * administrator sees is computed from settled payments less refunds
   * (lib/org/financial-year.ts costCentreSpend), as Reports does.
   */
  spentZarFy: number;
  /** The financial year of the budget, named by the calendar year in which it ends (lib/org/financial-year.ts). */
  fiscalYear: number;
  /** Display name beside the code (lib/org/cost-centres.ts). Missing on older records. */
  name?: string;
  /** Last change through the admin routes (lost-update guard). Missing on older records. */
  updatedAt?: string;
  updatedBy?: string;
}

export interface PolicyRule {
  id: string;
  description: string;
  /** A predicate over trip metadata: returns "pass" | "warn" | "fail" */
  matcher: (ctx: PolicyContext) => "pass" | "warn" | "fail";
  /** Human-readable reason emitted on match */
  reason: (ctx: PolicyContext) => string;
}

export interface PolicyContext {
  trip: Trip;
  user: User;
  costCentre?: CostCentre;
  totalZar: number;
}

export interface ApprovalFlowStep {
  id: string;
  kind:
    | "submit"
    | "ai-compliance"
    | "auto-approve"
    | "manager"
    | "dept-head"
    | "finance"
    | "cfo";
  /** When to fire — for branch steps */
  condition?: "always" | "over-cap" | "over-policy" | "group";
  slaMinutes?: number;
  threshold?: number; // ZAR threshold for finance / cfo
}

export interface ApprovalFlow {
  id: string;
  orgId: string;
  version: string;
  scope: string; // e.g. "domestic", "international", "group"
  isLive: boolean;
  steps: ApprovalFlowStep[];
}

export type BookingStatus = "draft" | "held" | "confirmed" | "cancelled";

export interface BookingLeg {
  kind: "flight" | "hotel" | "ground" | "visa" | "meal";
  vendor: string;
  reference?: string; // PNR / confirmation code (assigned at reservation)
  amountZar: number;
  vatZar: number;
  status?: BookingStatus; // defaults to "draft" until reserve_* tool runs
  /** ISO timestamp when a "held" reservation expires (PRD §12 Q4). After this,
   *  the hold is released and SEARCH re-quotes on resume. */
  heldUntil?: string;
  metadata: Record<string, unknown>;
  /* Added for dated offers (all optional; older records load without them). */
  /** Offer this leg was built from, as issued by search (lib/providers). */
  offerId?: string;
  /** ISO timestamp when the offer was quoted. */
  quotedAt?: string;
  /** ISO timestamp after which the quote must be refreshed before booking. */
  quoteExpiresAt?: string;
  /** Data origin; "demo" = simulated inventory. Absent on legacy records. */
  source?: "demo";
  /** VAT rule applied to vatZar (lib/tax/vat.ts VatCategory). */
  vatCategory?: string;
}

/** Single stage's AI output snapshot, stored on the Trip. */
export interface StageOutput {
  stage: string;
  dsl: string;
  /** Parsed DSL nodes (serialisable). */
  nodes: unknown;
  toolCalls: AiToolCall[];
  contractOk: boolean;
  ranAt: string;
  /** Generation latency in ms (model + tools). */
  durationMs: number;
}

export type TripStatus =
  | "draft"
  | "awaiting-approval"
  | "approved"
  | "booked"
  | "in-flight"
  | "completed"
  | "cancelled";

export type TripStage =
  | "plan"
  | "self-confirm"
  | "approve"
  | "finance-approve"
  | "search"
  | "book"
  | "pay"
  | "distribute"
  | "match"
  | "resolve"
  | "vat-batch"
  | "post-gl"
  | "done"
  | "cancelled";

export type PipelineKind = "booking" | "expense";

export interface TripApprovalWorkflow {
  kind: "self" | "single" | "dual";
  /** Increased after a re-quote so old decisions cannot authorise a new round. */
  round?: number;
  selfCapZar?: number;
  /** Gate names also identify their records in trip.approvals. */
  steps: Array<{
    key: "policy-auto" | "self-confirm" | "approve" | "finance-approve";
    actorId: string;
    actorName: string;
    roleLabel: string;
    /**
     * Set when the approver the settings name is a traveller on this trip
     * (or its owner) and the decision was routed to someone else instead.
     */
    conflict?: { originalActorId: string; reason: "traveller" | "owner"; via: "manager" | "finance-approver" };
    /** Set when the approver the settings name was away and the step went to their stand-in (lib/org/out-of-office.ts). */
    delegation?: StepDelegation;
  }>;
}

export interface Trip {
  /** Booking that this expense workflow reconciles; used for idempotent creation. */
  sourceTripId?: string;
  id: string;
  orgId: string;
  /** Historical 6-pattern label kept for back-compat; canonical model uses `stage`. */
  pattern: "01" | "02" | "03" | "04" | "05" | "06";
  pipeline?: PipelineKind;
  ownerId: string;
  travellerIds: string[];
  /** Where the traveller departs from (free-form city or IATA, parsed from prompt). */
  origin?: string;
  destination: string;
  startDate: string;
  endDate: string;
  costCentreId: string;
  status: TripStatus;
  /** Current stage in the pipeline. */
  stage?: TripStage;
  /** Missing on older records, which retain the single-approver workflow. */
  approvalWorkflow?: TripApprovalWorkflow;
  /** One snapshot per stage that has run on this trip. */
  stageOutputs?: StageOutput[];
  /** Free-text seed prompt that started this trip. */
  initialPrompt?: string;
  /** Structured brief parsed from the initial prompt (LLM JSON output).
   *  Preserves time constraints, purpose, and notes that don't fit elsewhere.
   *  Also tracks multi-turn clarification state when the initial prompt
   *  doesn't contain enough info for the planner to proceed. */
  brief?: {
    purpose?: string;
    arriveByLocal?: string;
    departByLocal?: string;
    notes?: string;
    /** "complete" → all critical fields known, PLAN may proceed.
     *  "needs-clarification" → AI has asked a question, waiting for user reply. */
    status?: "complete" | "needs-clarification";
    /** The question the AI is currently asking the user (when needs-clarification). */
    pendingQuestion?: string;
    /** What fields are missing — for UI hinting + debugging. */
    missing?: string[];
    /** The departure city is the traveller's base city, not one they named. */
    originFromBase?: boolean;
    /** The same, in words a person reads ("return date"); show these, never `missing`. */
    missingLabels?: string[];
    /** What the intake has actually understood while it is still asking. The
     *  trip's own start and end dates hold placeholders until the brief is
     *  complete, so a view shows these instead (absent = not known yet). */
    understood?: {
      origin?: string;
      destination?: string;
      startDate?: string;
      endDate?: string;
      paxCount?: number;
      /** The departure city is the traveller's base city, not something they said. */
      originFromBase?: boolean;
    };
    /** Back-and-forth between user and brief-parser AI before the trip is fully specified. */
    conversation?: Array<{ role: "user" | "assistant"; content: string; at: string }>;
    /**
     * An open edit of a planned trip (round 12 Z1, Z3): opened by "Edit
     * brief", closed when the answer is applied or the person keeps the trip
     * as it is. The trip, its cart and its total stay as they were until then.
     * `since` is the conversation index of the edit question.
     */
    editing?: { openedAt: string; since: number };
  };
  /** Set by Stage PAY when the current total exceeds the approved cap by > tolerance. */
  dynamicReapprovalDeltaZar?: number;
  /** Cap that was last approved by an approver. */
  approvedCapZar?: number;
  /** True if this trip has been rerouted back to Approve from Pay due to a
   *  price delta. Used so the next manager approval can short-circuit
   *  Search/Book and resume directly at Pay (cart hasn't changed). */
  rerouteFromPay?: boolean;
  /** True if held inventory expired and the trip was bounced back to SEARCH to
   *  re-quote (PRD §12 Q4). Lets the UI explain why the cart was refreshed. */
  holdsExpired?: boolean;
  /** Settled payment record. */
  paymentRecord?: {
    /** Net amount charged: the original charge plus additional charges minus refunds. */
    chargedZar: number;
    cardLast4: string;
    settledAt: string;
    /** Reference of the original charge. */
    reference: string;
    /** Simulated additional charges and refunds from change / cancellation requests (R14). */
    adjustments?: PaymentAdjustment[];
  };
  /**
   * Change and cancellation requests on the booked trip (Navan R14), oldest
   * first. At most one is "pending"; while it is, the trip sits at an
   * approval stage of a new approval round (lib/pipeline/changes.ts).
   */
  changeRequests?: TripChangeRequest[];
  /**
   * Expense claims only: the booking this claim reconciles was cancelled
   * after the claim was created. The claim stays open; see changes.ts.
   */
  sourceBookingCancelled?: { at: string; changeRequestId: string; refundedZar: number };
  /**
   * Booking waits for traveller profiles (organisation setting on, real
   * sign-in): set at search → book, re-checked on the owner's confirm-cart,
   * removed when complete. `since` is when it started waiting.
   */
  profileHold?: { since: string; checkedAt: string; travellers: ProfileGapEntry[] };
  /** Setting off (or demonstration sign-in): booked anyway with these gaps; set at search → book. */
  profileWarning?: { at: string; travellers: ProfileGapEntry[] };
  totalZar: number;
  bookings: BookingLeg[];
  approvals: ApprovalDecision[];
  /** Traveller's reason for an out-of-policy submission (lib/policy/justification.ts). */
  policyJustification?: PolicyJustification;
  /**
   * What the travel desk actually issued for the booked (simulated) legs:
   * supplier references, prices paid, tickets and vouchers (lib/org/fulfilment.ts).
   * A record after the pipeline's own book and pay steps, not a stage.
   */
  fulfilment?: TripFulfilment;
  /** Offers the server issued for this trip; required-mode carts accept only these (lib/providers/issued.ts). */
  issuedOffers?: IssuedOffer[];
  /** Policy result and hotel caps recorded when the trip was submitted for approval. */
  policyAtSubmission?: PolicySubmissionRecord;
  /**
   * Set while a planned trip waits at PLAN because its cart is outside policy
   * and no reason was given; cleared when it is submitted or re-planned. The
   * UI asks for a reason and sends it with confirm-plan.
   */
  submissionHold?: SubmissionHold;
  /**
   * The traveller reviews the prepared cart and submits it themselves: set
   * when the plan's cart was built from what a person typed (Hub prompt,
   * clarify answers), not from a server fixture cart (scenario tiles,
   * guided demo, seed-sample). Absent on fixture trips and old records,
   * which keep the plan → approve cascade.
   */
  reviewBeforeSubmit?: boolean;
  /**
   * Seats counted in the request but not yet named (round 12 Z2): "3 people"
   * with nobody named leaves 2. The cart is priced for travellerIds plus
   * these, and the trip cannot be submitted until everyone is named.
   */
  unnamedTravellers?: number;
  /**
   * The owner (or their delegate) took back a request that was still waiting
   * for a decision (operation "withdraw"). The trip is cancelled; nothing was
   * booked or paid. `releasedReferences` are reservation holds cancelled
   * through the provider.
   */
  withdrawal?: {
    by: string;
    at: string;
    stage: "approve" | "finance-approve";
    round: number;
    approverId: string | null;
    reason?: string;
    releasedReferences: string[];
  };
  /**
   * The current cart against policy, refreshed whenever the cart changes at
   * plan (and at submission). The UI reads this, not tool output.
   */
  policy?: TripPolicyState;
  createdAt: string;
  updatedAt: string;
}

export interface TripFulfilment {
  items: FulfilmentItem[];
  /** Set when every current leg is issued; the travellers were told then. */
  completedAt?: string;
  updatedAt: string;
}

/** One booked leg as the travel desk issued it. `legKey` ties it to trip.bookings (lib/org/fulfilment.ts legKey). */
export interface FulfilmentItem {
  legKey: string;
  kind: BookingLeg["kind"];
  /** The price the approver approved for this leg, in rand, when the record was first made. */
  approvedZar: number;
  supplier?: string;
  /** PNR, ticket number or hotel confirmation. */
  supplierReference?: string;
  paid?: { amount: number; currency: string; amountZar: number; paidOn: string; fx?: ReceiptFx };
  /** paid.amountZar − approvedZar, and as a percentage of approvedZar. */
  differenceZar?: number;
  differencePercent?: number | null;
  /** Set when the difference is above the organisation's tolerance. */
  priceReview?: {
    state: "pending" | "approved" | "declined";
    approverId: string;
    requestedAt: string;
    /** The paid amount the review is about; a new price starts a new review. */
    amountZar: number;
    decidedAt?: string;
    decidedBy?: string;
    note?: string;
  };
  file?: { key: string; name: string; contentType: "application/pdf" | "image/jpeg" | "image/png"; size: number; sha256: string; uploadedAt: string; uploadedBy: string };
  note?: string;
  status: "open" | "issued";
  issuedAt?: string;
  issuedBy?: string;
  updatedAt: string;
  updatedBy: string;
}

export interface PolicyJustification {
  text: string;
  submittedBy: string;
  /** When it was recorded (real time, like other audit timestamps). */
  at: string;
  /** Cart outcome the reason was given for. */
  outcome: PolicyOutcome;
  /** Rules that were not "within" at submission. */
  ruleIds: PolicyRuleId[];
  /** Approval round it was given in. */
  round: number;
}

export interface TripPolicyState {
  outcome: PolicyOutcome;
  results: PolicyRuleResult[];
  /** Cart total the evaluation was made on. */
  totalZar: number;
  /** True when submitting needs a reason (outside policy and none given this round). */
  justificationRequired: boolean;
  /** Restricted-destination row for the trip's destination, if any. */
  destination: DestinationNotice | null;
  /** The cart total against the traveller's tier cap, as numbers. */
  cap: PolicyCapCheck;
  /**
   * At the approval stages: for each flight / hotel leg that is not within
   * policy, the cheapest in-policy option from the search it came from.
   */
  alternatives?: LegAlternative[];
  /** Target price per searched leg (Navan P3, display only; lib/policy/target-price.ts). */
  targetPrices?: LegTargetPrice[];
}

/** The trip total against the tier cap and the cost-centre budget. */
export interface PolicyCapCheck {
  /** Traveller tier the cap was taken from. */
  tier: number;
  /** Tier trip cap in ZAR; null when the tier has no cap. */
  capZar: number | null;
  totalZar: number;
  /** capZar − totalZar: positive is the saving against the cap, negative is the amount over it; null without a cap. */
  differenceZar: number | null;
  /** Cost-centre budget still available; null when unknown. */
  budgetRemainingZar: number | null;
}

/** What a search suggests a leg should cost, and the chosen option's saving against it. */
export interface TargetPrice {
  /** Reference price for the whole leg (all travellers / all rooms and nights); null when the search returned nothing. */
  referenceZar: number | null;
  /** "hotel-cap": the stay's nightly caps × nights × rooms; "median": the median of the options returned. */
  basis: "hotel-cap" | "median" | null;
  /** Options the search returned. */
  optionCount: number;
}

export interface LegTargetPrice extends TargetPrice {
  legIndex: number;
  kind: "flight" | "hotel";
  vendor: string;
  amountZar: number;
  /** referenceZar − amountZar: positive when the chosen option is cheaper than the target; null without a reference. */
  savingZar: number | null;
}

export interface LegAlternative {
  legIndex: number;
  kind: "flight" | "hotel";
  vendor: string;
  amountZar: number;
  /** The leg's own result: its item rules and the trip total it produces. */
  outcome: PolicyOutcome;
  /** Cheapest option of the same search that is within policy; null when there is none. */
  alternative: {
    offerId: string;
    vendor: string;
    /** Flight number or hotel name. */
    label: string;
    amountZar: number;
    /** amountZar of the leg minus this option's amount (negative when the in-policy option costs more). */
    savingZar: number;
    quoteExpiresAt: string;
  } | null;
}

export interface PaymentAdjustment {
  kind: "charge" | "refund";
  /** Positive amount in ZAR. */
  amountZar: number;
  reference: string;
  settledAt: string;
  changeRequestId: string;
}

export type ChangeRequestStatus = "pending" | "declined" | "completed";

export interface TripChangeRequest {
  id: string;
  type: "change" | "cancellation";
  reason: string;
  requestedBy: string;
  requestedAt: string;
  /** Stage the booked trip was at; it returns there (or to "cancelled") once decided. */
  fromStage: "distribute" | "done";
  /** Approval round the request is decided in. */
  round: number;
  status: ChangeRequestStatus;
  /** Date change: the new travel dates. */
  newStartDate?: string;
  newEndDate?: string;
  /** What happens to each affected leg; `to` is the proposed new leg. */
  legs: Array<{ legIndex: number; action: "cancel" | "replace"; from: BookingLeg; to?: BookingLeg }>;
  currentTotalZar: number;
  proposedTotalZar: number;
  /** proposed − current: positive is an additional charge, negative a refund. */
  deltaZar: number;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  result?: {
    completedAt: string;
    /** Additional charge (positive) or refund (negative) actually settled. */
    paymentDeltaZar: number;
    paymentReference: string | null;
    cancelledReferences: string[];
    newReferences: string[];
  };
}

export interface SubmissionHold {
  /** destination_blocked: the destination is blocked and the trip cannot be submitted. */
  code: "policy_justification_required" | "destination_blocked";
  /** Minimum reason length after trimming, in characters. */
  minChars: number;
  outcome: PolicyOutcome;
  /** Rules that are not "within". */
  ruleIds: PolicyRuleId[];
  results: PolicyRuleResult[];
  at: string;
  /** With destination_blocked: the row that blocks it. */
  destination?: DestinationNotice;
}

export interface IssuedOffer {
  offerId: string;
  kind: "flight" | "hotel";
  issuedAt: string;
  quoteExpiresAt: string;
}

/**
 * Set at plan → approval. Later evaluations of this trip use these hotel
 * caps, so an admin change applies to new searches only.
 */
export interface PolicySubmissionRecord {
  round: number;
  at: string;
  outcome: PolicyOutcome;
  results: PolicyRuleResult[];
  /** The organisation's hotel caps at submission; null when none were configured. */
  hotelCaps: HotelCapPolicy | null;
  /** Restricted destinations at submission; absent on records made before R13. */
  restrictedDestinations?: RestrictedDestinationPolicy | null;
  /** The destination row that applied at submission. */
  destination?: DestinationNotice | null;
  /** Tier and cap amounts as numbers (absent on records made before round 5). */
  cap?: PolicyCapCheck;
  /** Cheapest in-policy option per leg that was not within policy, at submission. */
  alternatives?: LegAlternative[];
  /** Target price per searched leg (Navan P3, display only; lib/policy/target-price.ts). */
  targetPrices?: LegTargetPrice[];
}

export interface ApprovalDecision {
  stepId: string;
  round?: number;
  approverId: string;
  decision: "approve" | "approve-with-note" | "decline" | "auto";
  note?: string;
  decidedAt: string;
}

export interface Receipt {
  resolution?: "business" | "personal";
  id: string;
  tripId: string;
  vendor: string;
  amountZar: number;
  vatZar: number;
  date: string;
  category: "flight" | "hotel" | "ground" | "meals" | "other";
  status: "matched" | "auto" | "flag";
  /** ISO 4217 code of the original document; ZAR when absent. */
  currency?: string;
  /** False when the line has no receipt document (e.g. a card feed line). Absent means attached. */
  receiptAttached?: boolean;
  description?: string;
  /** Tax-invoice particulars (lib/expenses/types.ts). */
  invoice?: InvoiceDetails;
  /** Expense rule review (lib/expenses/queue.ts). */
  review?: ReceiptReview;
  /** "manual": typed in by a person (lib/expenses/entry.ts); "allowance": a per diem or mileage line without a receipt (lib/expenses/allowances.ts); absent for generated sample data. */
  source?: "manual" | "allowance";
  /** For source "allowance": how the amount was computed. */
  allowance?: AllowanceDetails;
  /** Amount on the document in its own currency; amountZar is what the claim pays. */
  amountOriginal?: number;
  /** Foreign currency only: where amountZar came from (lib/expenses/fx-rates.ts). Missing on ZAR receipts and older records. */
  fx?: ReceiptFx;
  /** Attached receipt document (lib/expenses/storage.ts). */
  file?: ReceiptFileMeta;
  /**
   * Entered with a receipt reader (round 11 Y4, lib/providers/receipt-reading.ts):
   * per readable field, whether the saved value was read, corrected after
   * reading, or typed. Absent: entered by hand without reading.
   */
  entry?: {
    reader: string;
    readAt: string;
    sources: Record<"vendor" | "date" | "amount" | "currency" | "vatZar" | "invoiceKind", "read" | "corrected" | "typed">;
    confidence: Partial<Record<"vendor" | "date" | "amount" | "currency" | "vatZar" | "invoiceKind", number>>;
  };
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt?: string;
}

/** Passport / travel-doc fields lifted off a photo by OCR (PRD §12 Q8). */
export interface PassportFields {
  passportNumber?: string;
  surname?: string;
  givenNames?: string;
  nationality?: string;
  dateOfBirth?: string; // ISO yyyy-mm-dd
  sex?: string;
  expiryDate?: string; // ISO yyyy-mm-dd
}

/**
 * One per (group trip × traveller) info-collection invite. The organizer
 * shares a per-traveller link; the traveller opens it on their phone, snaps a
 * passport photo, OCR fills the fields, they confirm. Lives in the store so the
 * organizer's dashboard can poll progress.
 */
export interface CollectionSession {
  token: string; // random share secret — the URL slug
  tripId: string;
  travellerId: string;
  /** pending → traveller hasn't opened/scanned. scanning → OCR in flight.
   *  review → fields extracted, awaiting traveller confirm. collected → done. */
  status: "pending" | "scanning" | "review" | "collected";
  extracted?: PassportFields;
  /** Scanned fields awaiting the traveller's confirmation, encrypted like
   *  profile fields (lib/collect/sessions.ts); cleared on submit or expiry. */
  extractedEnc?: string;
  /** Extra travel prefs we collect at the same time. */
  dietary?: string;
  seatPreference?: "window" | "aisle" | "no-preference";
  createdAt: string;
  updatedAt: string;
}

export interface VatInvoice {
  id: string;
  tripId: string;
  receiptId: string;
  amountZar: number;
  vatZar: number;
  sarsValid: boolean;
  batchId?: string;
}

export interface AiAgentRun {
  id: string;
  agent: string; // e.g. "Booking-04A"
  taskId: string;
  stepIdx: number;
  toolCalls: AiToolCall[];
  rawOutput: string;
  parsedDsl: unknown;
  startedAt: string;
  completedAt?: string;
  status: "running" | "done" | "blocked" | "failed";
}

export interface AiToolCall {
  fn: string;
  args: Record<string, unknown>;
  result?: unknown;
  ok: boolean;
  ms: number;
}

export interface AiTask {
  id: string;
  orgId: string;
  pattern: "01" | "02" | "03" | "04" | "05" | "06";
  initiatorId: string;
  userPrompt: string;
  status:
    | "running"
    | "needs-input"
    | "awaiting-approval"
    | "completed"
    | "cancelled";
  currentStep: number;
  totalSteps: number;
  steps: AiTaskStep[];
  tripId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiTaskStep {
  idx: number;
  title: string;
  agent: string;
  state: "pending" | "running" | "needs-input" | "done" | "blocked";
  aiSay: string;
  thought: string;
  toolCalls: AiToolCall[];
  output?: unknown;
}

export interface AuditLogEntry {
  id: string;
  orgId: string;
  actorId: string;
  actorKind: "human" | "ai" | "system";
  action: string;
  subjectKind:
    | "trip"
    | "task"
    | "approval"
    | "user"
    | "policy"
    | "receipt"
    | "vat"
    | "notification";
  subjectId: string;
  payload: Record<string, unknown>;
  hashPrev: string | null;
  hash: string;
  at: string;
}

/** Password credential for a User. Never returned by any API. */
export interface UserCredential {
  userId: string;
  /** scrypt$N$r$p$saltBase64$hashBase64 */
  passwordHash: string;
  updatedAt: string;
}

/** Server-side login session. Only a SHA-256 of the cookie token is stored. */
export interface AuthSession {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  /** The person's role when signed in; a session ends when the role changes. */
  role?: Role;
}

/**
 * One-time password-setup link issued by an administrator. Only a SHA-256 of
 * the token is stored; a token works once and expires.
 */
export interface PasswordSetupToken {
  id: string;
  orgId: string;
  userId: string;
  tokenHash: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
  /** Set when a newer link for the same user replaced this one. */
  revokedAt?: string;
}

export type NotificationKind = "approval-request" | "approval-result" | "booking-confirmed" | "action-needed";

/**
 * One e-mail waiting in (or done with) the outbox. Created in the same
 * transaction as the audit entry that caused it; the id is
 * `<audit id>:<recipient user id>`, so an event reaches a person once.
 */
export interface OutboxNotification {
  id: string;
  orgId: string;
  kind: NotificationKind;
  auditId: string;
  tripId: string;
  recipientId: string;
  /** Address at the time of the event. */
  to: string;
  subject: string;
  text: string;
  html: string;
  /** pending → sending → sent | failed (retry budget spent) | suppressed (not on the allow-list). */
  status: "pending" | "sending" | "sent" | "failed" | "suppressed";
  attempts: number;
  nextAttemptAt: string;
  lastError?: string;
  /** "smtp" or "log" — how it was finally handled. */
  transport?: "smtp" | "log";
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  /** Times an administrator re-queued it after it failed. */
  manualRetries?: number;
}
