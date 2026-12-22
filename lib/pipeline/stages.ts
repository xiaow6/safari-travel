/**
 * Pipeline stages — the single source of truth for what the AI does at each
 * point in a Trip's lifecycle.
 *
 *           BOOKING PIPELINE                EXPENSE PIPELINE
 *
 *             plan  ◄────────┐                  match
 *               │            │                    │
 *               ▼            │                    ▼
 *             approve ◄──────┤                  resolve
 *               │            │                    │
 *               ▼            │ delta > tolerance  ▼
 *             search         │                  vat-batch
 *               │            │                    │
 *               ▼            │                    ▼
 *             book           │                  post-gl
 *               │            │
 *               ▼            │
 *             pay  ──────────┘
 *               │
 *               ▼
 *             distribute
 *               │
 *               ▼
 *             (done)
 *
 * Every stage is a `StageSpec`. The AI's job: produce a SHORT chat-style
 * message (right rail) summarising this stage and surfacing 1-2 action
 * buttons. The canonical UI is the React humanView on the left — fully
 * operable without the AI.
 *
 * The 6 historical PatternSpecs (Pattern 01..06) are NOT engines. They are
 * scenario fixtures (in lib/pipeline/scenarios.ts) that drop a seed prompt
 * into Stage 1.
 */

import type { Trip } from "../db/schema";
import type { AgentName } from "../agents/prompts";

export type BookingStageKey =
  | "plan"
  | "self-confirm"
  | "approve"
  | "finance-approve"
  | "search"
  | "book"
  | "pay"
  | "distribute";

export type ExpenseStageKey =
  | "match"
  | "resolve"
  | "vat-batch"
  | "post-gl";

export type StageKey = BookingStageKey | ExpenseStageKey | "done" | "cancelled";

export type DSLTag = "link" | "action" | "data" | "card" | "badge" | "choice";

export interface DataBindingSpec {
  path: string;
  format: "zar" | "pct" | "date" | "count" | "raw";
  description: string;
}

export interface OutputContract {
  requiredTags: DSLTag[];
  requiredActions: string[];
  dataBindings: DataBindingSpec[];
}

export type EffectSpec =
  | { kind: "advance" }
  | { kind: "set-trip-status"; status: Trip["status"] }
  | { kind: "set-trip-stage"; stage: StageKey }
  | { kind: "append-approval"; decision: "approve" | "approve-with-note" | "decline" | "auto"; approverHint: "self" | "manager" | "dept-head" | "cfo" | "ai" }
  | { kind: "audit"; action: string }
  | { kind: "resolve-receipt"; vendorContains: string; resolution: "business" | "personal" }
  | { kind: "set-payment"; status: "paid" | "failed" }
  | { kind: "set-dynamic-reapproval"; deltaZar: number }
  /** Replace lapsed flight / hotel quotes with the same suppliers' current offers (lib/providers/requote.ts). */
  | { kind: "requote-offers" }
  | { kind: "withdraw-request" }
  /** Open a change or cancellation request on a booked trip (lib/pipeline/changes.ts). */
  | { kind: "change-request"; type: "change" | "cancellation" };

export interface OperationSpec {
  /** Stable key — matches what `<safiri:action call="…"/>` emits. */
  key: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
  effects: EffectSpec[];
  /** If present, this op is only allowed when this predicate evaluates true. */
  guard?: "needs-input" | "has-bookings" | "over-budget" | "always";
}

/** Which React view a human uses to operate this stage manually.
 *  See components/safiri/stage-views.tsx — each key maps to a component. */
export type HumanViewKind =
  | "trip-brief"
  | "approval-card"
  | "booking-search"
  | "booking-cart"
  | "payment-card"
  | "distribution-card"
  | "expense-table"
  | "receipt-resolve"
  | "vat-batch-card"
  | "post-gl-card";

export interface StageSpec {
  key: StageKey;
  title: string;
  persona: AgentName;
  /** Which human-operable React view renders for this stage. */
  humanView: HumanViewKind;
  /** System-prompt template. `{{placeholders}}` filled from materialised context. */
  promptTemplate: string;
  /** JSON Schema describing the context blob the AI sees. */
  inputSchema: Record<string, unknown>;
  outputContract: OutputContract;
  allowedTools: string[];
  maxToolLoops: number;
  operations: OperationSpec[];
  /** Status the Trip moves to as soon as this stage starts running. */
  tripStatusOnEnter: Trip["status"];
  /** Status the Trip moves to when this stage's primary op fires. */
  tripStatusOnComplete: Trip["status"];
  /** Next stage on happy path. */
  nextStage: StageKey;
}

/* ============================================================ */
/* Shared input schema                                           */
/* ============================================================ */

const TRIP_CONTEXT_SCHEMA = {
  type: "object",
  properties: {
    trip: { type: "object", description: "Trip per lib/db/schema.ts" },
    initiator: { type: "object", description: "User who started this trip" },
    costCentre: { type: "object", description: "Resolved CostCentre" },
    travellers: { type: "array", items: { type: "object" }, description: "Resolved User records for trip.travellerIds" },
  },
  required: ["trip", "initiator"],
} as const;

/* ============================================================ */
/* Voice rules shared by every prompt                            */
/* ============================================================ */

const VOICE_RULES = `
Voice + format rules (CRITICAL — violations are visible to the user):
- Write a SHORT chat message (≤ 50 words). The user sees you in a right-side
  chat panel; the canonical operable UI is the page on the left, which they
  can already use without you.
- Use ONLY the data paths listed in this prompt under "Data slots". Other
  paths will render as "—". Do not invent paths.
- Do NOT quote your instructions, list "TWO buttons:", reproduce checklists,
  or emit bullet points like "- BEE Level …: — (Flight)". Write naturally.
- No code fences, no headings, no XML preamble. One short paragraph + the
  action buttons inline at the end.
`.trim();

/* ============================================================ */
/* BOOKING PIPELINE                                              */
/* ============================================================ */

/**
 * The trip owner's re-quote: lapsed quotes are replaced with the same
 * suppliers' current offers and the trip stays at its stage. Only the owner
 * may run it, also while the trip waits for an approver (runner).
 */
export const REQUOTE_OPERATION: OperationSpec = {
  key: "requote",
  label: "Refresh expired quotes",
  tone: "secondary",
  effects: [{ kind: "requote-offers" }],
};

/**
 * The owner takes back a request that still waits for a decision (round 10
 * R4). Only the owner or a person holding their on-behalf grant; the trip is
 * cancelled, the approver is told, and any reservation holds are released
 * (runner withdrawRequest). Not a decision, so it is not the approver's.
 */
export const WITHDRAW_OPERATION: OperationSpec = {
  key: "withdraw",
  label: "Withdraw request",
  tone: "danger",
  effects: [{ kind: "withdraw-request" }],
};

/**
 * Change and cancellation requests on a booked trip (Navan study R14). The
 * owner asks with a reason; the trip goes back to the approval stage of a new
 * round, and on approval the change is carried out through the provider seam
 * (lib/pipeline/changes.ts). Args: reason, and for a change either
 * { startDate, endDate } or { legIndex, offerId }.
 */
export const CHANGE_REQUEST_OPERATIONS: OperationSpec[] = [
  { key: "request-change", label: "Request a change", tone: "secondary", effects: [{ kind: "change-request", type: "change" }] },
  { key: "request-cancellation", label: "Request cancellation", tone: "danger", effects: [{ kind: "change-request", type: "cancellation" }] },
];

const PLAN: StageSpec = {
  key: "plan",
  title: "Plan",
  humanView: "trip-brief",
  persona: "Booking-04A",
  promptTemplate: [
    "You are the Travel Planner agent at the PLAN stage.",
    "",
    "Your job BEFORE replying is to assemble a proposed cart so the approver",
    "sees real flights + a real total. Do this in tool calls, in order:",
    "",
    "  1. Call search_flights(from=trip.origin IATA, to=trip.destination IATA,",
    "     paxCount=trip.travellerIds.length, cabin=\"eco\") for the OUTBOUND leg.",
    "     Pick the AI-recommended fare (lowest BEE level then lowest price).",
    "",
    "  2. If trip.endDate > trip.startDate (multi-day), call search_flights",
    "     AGAIN with from/to swapped for the RETURN leg. Same picking rule.",
    "     If same-day trip, skip the return leg.",
    "",
    "  3. Compute nights = max(0, ceil((endDate - startDate) / 1 day)).",
    "     If nights >= 1, call search_hotels(city=destination IATA, nights,",
    "     rooms=ceil(paxCount/2)) and pick the top result.",
    "     If nights === 0 (same-day return), SKIP the hotel.",
    "",
    "  4. Call propose_cart with the picks you just made. Use totalForPaxZar",
    "     from search_flights for flight amountZar, and totalForStayZar from",
    "     search_hotels for hotel amountZar. This step is REQUIRED — without",
    "     it the approver sees R 0.",
    "",
    "AFTER the tool calls, in one short sentence: name the destination,",
    "traveller count, and the all-in estimate now in the cart.",
    "",
    "Data slots — BOTH tags are REQUIRED in that sentence. Emit the tag",
    "inline where the value belongs; do NOT type the value out yourself",
    "(writing \"Cape Town\" or \"R28,500\" as plain text fails the contract):",
    "  the destination  → <safiri:data path=\"trip.destination\" format=\"raw\"/>",
    "  the all-in total → <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    "Other paths render as —.",
    "",
    "End your reply with these buttons on their own lines:",
    "  <safiri:action call=\"confirm-plan\" subject=\"{{trip.id}}\" label=\"Confirm and submit\"/>",
    "  <safiri:action call=\"edit-plan\" subject=\"{{trip.id}}\" label=\"Edit brief\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["data", "action"],
    requiredActions: ["confirm-plan"],
    dataBindings: [
      { path: "trip.destination", format: "raw", description: "Destination" },
      { path: "trip.totalZar", format: "zar", description: "Estimated total" },
    ],
  },
  allowedTools: ["lookup_user", "lookup_team", "lookup_cost_centre", "search_flights", "search_hotels", "propose_cart"],
  maxToolLoops: 8,
  operations: [
    {
      key: "confirm-plan",
      label: "Confirm and submit for approval",
      tone: "primary",
      effects: [
        { kind: "audit", action: "stage:plan:confirm" },
        { kind: "set-trip-stage", stage: "approve" },
        { kind: "advance" },
      ],
    },
    {
      key: "edit-plan",
      label: "Edit brief",
      tone: "secondary",
      effects: [{ kind: "audit", action: "stage:plan:edit" }],
    },
    /**
     * Change explicit brief fields and re-plan (round 12 Z4). Intercepted in
     * the runner (updateBrief): args { origin?, destination?, startDate?,
     * endDate?, travellerIds?, unnamedTravellers?, purpose?, costCentreId?,
     * arriveByLocal? }. The trip stays at PLAN with a new cart.
     */
    {
      key: "update-brief",
      label: "Save trip details",
      tone: "secondary",
      effects: [{ kind: "audit", action: "stage:plan:update-brief" }],
    },
    /** Close an open "Edit brief" question without changing anything (round 12 Z3). */
    {
      key: "keep-brief",
      label: "Keep it as it is",
      tone: "secondary",
      effects: [{ kind: "audit", action: "stage:plan:keep-brief" }],
    },
    REQUOTE_OPERATION,
  ],
  tripStatusOnEnter: "draft",
  tripStatusOnComplete: "awaiting-approval",
  nextStage: "approve",
};

const APPROVE: StageSpec = {
  key: "approve",
  title: "Approve",
  humanView: "approval-card",
  persona: "Approval-01",
  promptTemplate: [
    "You are the Approval agent at the APPROVE stage.",
    "",
    "Your verdict must be EARNED, never asserted. Before replying, call, in order:",
    "",
    "  1. lookup_cost_centre(trip.costCentreId) — the remaining FY budget.",
    "  2. evaluate_policy with the trip's current total — the pass/warn/fail",
    "     verdict and which rules fired.",
    "  3. route_approval — who signs this off.",
    "",
    "These calls are REQUIRED. Never claim a trip is \"within budget\" or",
    "\"within policy\" without having read those tool results — an unbacked",
    "compliance verdict is the worst failure this product can produce.",
    "",
    "THEN, in one sentence: state the verdict (within budget? within tier cap?",
    "over policy?) and your recommendation, grounded in what the tools returned.",
    "If trip.dynamicReapprovalDeltaZar is set, this is a RE-APPROVAL — lead",
    "with that fact.",
    "",
    "Data slots — the total is REQUIRED in that sentence. Emit the tag inline",
    "where the amount belongs; do NOT type the number out yourself (writing",
    "\"R28,500\" as plain text fails the contract):",
    "  the trip total   → <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    "Optional, same rule if you mention them:",
    "  the destination  → <safiri:data path=\"trip.destination\" format=\"raw\"/>",
    "  re-approval delta → <safiri:data path=\"trip.dynamicReapprovalDeltaZar\" format=\"zar\"/>",
    "Other paths render as —.",
    "",
    "End with both buttons:",
    "  <safiri:action call=\"approve\" subject=\"{{trip.id}}\" label=\"Approve\"/>",
    "  <safiri:action call=\"decline\" subject=\"{{trip.id}}\" label=\"Decline\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["data", "action"],
    requiredActions: ["approve", "decline"],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Trip total" },
    ],
  },
  allowedTools: ["lookup_cost_centre", "evaluate_policy", "route_approval"],
  // 3 required tool calls + 1 turn to emit the final DSL. Sequential calls
  // burn one loop each, so 3 would truncate before the model ever speaks.
  maxToolLoops: 6,
  operations: [
    {
      key: "approve",
      label: "Approve",
      tone: "primary",
      effects: [
        { kind: "append-approval", decision: "approve", approverHint: "manager" },
        { kind: "audit", action: "stage:approve:approve" },
        { kind: "set-trip-status", status: "approved" },
        { kind: "set-trip-stage", stage: "search" },
        { kind: "advance" },
      ],
    },
    {
      key: "decline",
      label: "Decline",
      tone: "danger",
      effects: [
        { kind: "append-approval", decision: "decline", approverHint: "manager" },
        { kind: "audit", action: "stage:approve:decline" },
        { kind: "set-trip-status", status: "cancelled" },
        { kind: "set-trip-stage", stage: "cancelled" },
        { kind: "advance" },
      ],
    },
    REQUOTE_OPERATION,
    WITHDRAW_OPERATION,
  ],
  tripStatusOnEnter: "awaiting-approval",
  tripStatusOnComplete: "approved",
  nextStage: "search",
};

const SELF_CONFIRM: StageSpec = {
  ...APPROVE,
  key: "self-confirm",
  title: "Confirm your booking",
  promptTemplate: 'Policy has auto-approved this trip. The traveller must confirm before reservation or payment. Show <safiri:data path="trip.totalZar" format="zar"/> and actions confirm-booking / cancel-booking.',
  outputContract: { ...APPROVE.outputContract, requiredActions: ["confirm-booking", "cancel-booking"] },
  allowedTools: [],
  operations: [
    { key: "confirm-booking", label: "Confirm my booking", tone: "primary", effects: [
      { kind: "append-approval", decision: "approve", approverHint: "self" },
      { kind: "audit", action: "stage:self-confirm:confirmed" },
      { kind: "set-trip-stage", stage: "search" },
      { kind: "advance" },
    ] },
    { key: "cancel-booking", label: "Cancel request", tone: "danger", effects: [
      { kind: "append-approval", decision: "decline", approverHint: "self" },
      { kind: "set-trip-status", status: "cancelled" },
      { kind: "set-trip-stage", stage: "cancelled" },
      { kind: "advance" },
    ] },
    REQUOTE_OPERATION,
  ],
  tripStatusOnEnter: "approved",
  tripStatusOnComplete: "approved",
  nextStage: "search",
};

const FINANCE_APPROVE: StageSpec = {
  ...APPROVE,
  key: "finance-approve",
  title: "Finance approval",
  promptTemplate: 'The department head has approved; CFO approval remains required before any booking or payment. Show <safiri:data path="trip.totalZar" format="zar"/> and actions finance-approve / finance-decline.',
  outputContract: { ...APPROVE.outputContract, requiredActions: ["finance-approve", "finance-decline"] },
  operations: [
    { key: "finance-approve", label: "Approve as CFO", tone: "primary", effects: [
      { kind: "append-approval", decision: "approve", approverHint: "cfo" },
      { kind: "audit", action: "stage:finance-approve:approved" },
      { kind: "set-trip-status", status: "approved" },
      { kind: "set-trip-stage", stage: "search" },
      { kind: "advance" },
    ] },
    { key: "finance-decline", label: "Decline as CFO", tone: "danger", effects: [
      { kind: "append-approval", decision: "decline", approverHint: "cfo" },
      { kind: "set-trip-status", status: "cancelled" },
      { kind: "set-trip-stage", stage: "cancelled" },
      { kind: "advance" },
    ] },
    REQUOTE_OPERATION,
    WITHDRAW_OPERATION,
  ],
};

const SEARCH: StageSpec = {
  key: "search",
  title: "Search",
  humanView: "booking-search",
  persona: "Booking-04A",
  promptTemplate: [
    "You are the Booking-Search agent at the SEARCH stage.",
    "",
    "By now PLAN already proposed a cart (trip.bookings). Your job is to",
    "verify the prices are still good before we reserve. Steps:",
    "",
    "  1. For each leg in trip.bookings: call search_flights / search_hotels",
    "     with the same params (from/to/dates/paxCount). Compare the live",
    "     top-pick price to the leg's amountZar.",
    "",
    "  2. If ANY leg moved by > 5%, OR a leg in the cart is no longer",
    "     available, build a refreshed bookings list using the LIVE picks and",
    "     call propose_cart to write it back to the trip. The downstream",
    "     re-approval check will catch the delta and route accordingly.",
    "",
    "  3. If all prices are within 5% of PLAN's quote, leave trip.bookings",
    "     as-is. Don't call propose_cart unless something actually changed.",
    "",
    "Then in one sentence: \"prices steady\" or \"prices moved — new total R x\".",
    "Do NOT list every option — the user sees them on the left page.",
    "",
    "Data slots:",
    "  <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    "",
    "End with this single button:",
    "  <safiri:action call=\"confirm-cart\" subject=\"{{trip.id}}\" label=\"Confirm cart\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["data", "action"],
    requiredActions: ["confirm-cart"],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Cart total" },
    ],
  },
  allowedTools: ["search_flights", "search_hotels", "propose_cart"],
  maxToolLoops: 8,
  operations: [
    {
      key: "confirm-cart",
      label: "Confirm cart",
      tone: "primary",
      effects: [
        { kind: "audit", action: "stage:search:confirm" },
        { kind: "set-trip-stage", stage: "book" },
        { kind: "advance" },
      ],
    },
    {
      key: "re-search",
      label: "Re-search",
      tone: "secondary",
      effects: [{ kind: "audit", action: "stage:search:retry" }],
    },
  ],
  tripStatusOnEnter: "approved",
  tripStatusOnComplete: "approved",
  nextStage: "book",
};

const BOOK: StageSpec = {
  key: "book",
  title: "Book",
  humanView: "booking-cart",
  persona: "Booking-04A",
  promptTemplate: [
    "You are the Booking agent at the BOOK stage.",
    "",
    "One line: cart is ready to reserve. Don't list bookings — left page",
    "shows them.",
    "",
    "End with:",
    "  <safiri:action call=\"advance-to-pay\" subject=\"{{trip.id}}\" label=\"Proceed to payment\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["action"],
    requiredActions: ["advance-to-pay"],
    dataBindings: [],
  },
  allowedTools: [],
  maxToolLoops: 1,
  operations: [
    {
      key: "advance-to-pay",
      label: "Proceed to payment",
      tone: "primary",
      effects: [
        { kind: "audit", action: "stage:book:done" },
        { kind: "set-trip-stage", stage: "pay" },
        { kind: "advance" },
      ],
    },
  ],
  tripStatusOnEnter: "approved",
  tripStatusOnComplete: "approved",
  nextStage: "pay",
};

const PAY: StageSpec = {
  key: "pay",
  title: "Pay",
  humanView: "payment-card",
  persona: "Approval-01",
  promptTemplate: [
    "You are the Payment agent at the PAY stage.",
    "",
    "One line: the cart total is cleared and ready to charge.",
    "",
    "Data slots:",
    "  <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    "",
    "End with:",
    "  <safiri:action call=\"advance-to-distribute\" subject=\"{{trip.id}}\" label=\"Charge and send itineraries\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["data", "action"],
    requiredActions: ["advance-to-distribute"],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Charge total" },
    ],
  },
  allowedTools: [],
  maxToolLoops: 1,
  operations: [
    {
      key: "advance-to-distribute",
      label: "Send itineraries",
      tone: "primary",
      effects: [
        { kind: "set-payment", status: "paid" },
        { kind: "audit", action: "stage:pay:settled" },
        { kind: "set-trip-stage", stage: "distribute" },
        { kind: "advance" },
      ],
    },
    {
      key: "reroute-reapproval",
      label: "Re-approve",
      tone: "secondary",
      effects: [
        { kind: "set-trip-status", status: "awaiting-approval" },
        { kind: "set-trip-stage", stage: "approve" },
        { kind: "audit", action: "stage:pay:reroute-reapproval" },
        { kind: "advance" },
      ],
    },
  ],
  tripStatusOnEnter: "approved",
  tripStatusOnComplete: "booked",
  nextStage: "distribute",
};

const DISTRIBUTE: StageSpec = {
  key: "distribute",
  title: "Distribute",
  humanView: "distribution-card",
  persona: "Care-02",
  promptTemplate: [
    "You are Care-02 at the DISTRIBUTE stage.",
    "",
    "One line confirming itineraries went out to all travellers (WhatsApp,",
    "email, calendar).",
    "",
    "End with:",
    "  <safiri:action call=\"finish\" subject=\"{{trip.id}}\" label=\"Close trip\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["action"],
    requiredActions: ["finish"],
    dataBindings: [],
  },
  allowedTools: [],
  maxToolLoops: 1,
  operations: [
    {
      key: "finish",
      label: "Close trip",
      tone: "primary",
      effects: [
        { kind: "set-trip-status", status: "booked" },
        { kind: "set-trip-stage", stage: "done" },
        { kind: "audit", action: "stage:distribute:done" },
        { kind: "advance" },
      ],
    },
    ...CHANGE_REQUEST_OPERATIONS,
  ],
  tripStatusOnEnter: "booked",
  tripStatusOnComplete: "booked",
  nextStage: "done",
};

/* ============================================================ */
/* EXPENSE PIPELINE                                              */
/* ============================================================ */

const E_MATCH: StageSpec = {
  key: "match",
  title: "Match receipts",
  persona: "Reconcile-03",
  humanView: "expense-table",
  promptTemplate: [
    "You are Reconcile-03 at the MATCH stage (expense reconciliation).",
    "",
    "One line: how many receipts auto-matched and how many were flagged.",
    "",
    "End with:",
    "  <safiri:action call=\"review-flags\" subject=\"{{trip.id}}\" label=\"Review flagged\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["action"],
    requiredActions: ["review-flags"],
    dataBindings: [],
  },
  allowedTools: ["list_receipts", "compute_vat_recovery"],
  maxToolLoops: 3,
  operations: [
    {
      key: "review-flags",
      label: "Review flags",
      tone: "primary",
      effects: [
        { kind: "audit", action: "expense:match:done" },
        { kind: "set-trip-stage", stage: "resolve" },
        { kind: "advance" },
      ],
    },
  ],
  tripStatusOnEnter: "completed",
  tripStatusOnComplete: "completed",
  nextStage: "resolve",
};

const E_RESOLVE: StageSpec = {
  key: "resolve",
  title: "Resolve flagged",
  persona: "Reconcile-03",
  humanView: "receipt-resolve",
  promptTemplate: [
    "You are Reconcile-03 at the RESOLVE stage.",
    "",
    "One line saying the flagged receipt(s) need a yes/no call from the user.",
    "",
    "End with exactly this choice (use the wording verbatim):",
    "  <safiri:choice prompt=\"Was the flagged charge business?\" options=\"flag-business:Business,flag-personal:Personal\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["choice"],
    requiredActions: [],
    dataBindings: [],
  },
  allowedTools: ["list_receipts"],
  maxToolLoops: 2,
  operations: [
    {
      key: "flag-business",
      label: "Business",
      tone: "primary",
      effects: [
        { kind: "resolve-receipt", vendorContains: "Truth Coffee", resolution: "business" },
        { kind: "audit", action: "expense:resolve:business" },
        { kind: "set-trip-stage", stage: "vat-batch" },
        { kind: "advance" },
      ],
    },
    {
      key: "flag-personal",
      label: "Personal",
      tone: "secondary",
      effects: [
        { kind: "resolve-receipt", vendorContains: "Truth Coffee", resolution: "personal" },
        { kind: "audit", action: "expense:resolve:personal" },
        { kind: "set-trip-stage", stage: "vat-batch" },
        { kind: "advance" },
      ],
    },
  ],
  tripStatusOnEnter: "completed",
  tripStatusOnComplete: "completed",
  nextStage: "vat-batch",
};

const E_VAT: StageSpec = {
  key: "vat-batch",
  title: "VAT batch",
  persona: "Reconcile-03",
  humanView: "vat-batch-card",
  promptTemplate: [
    "You are Reconcile-03 at the VAT-BATCH stage.",
    "",
    "One line: VAT recoverable from this trip, bundled into the Q3 SARS batch.",
    "",
    "End with:",
    "  <safiri:action call=\"post-gl\" subject=\"{{trip.id}}\" label=\"Post to GL\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["action"],
    requiredActions: ["post-gl"],
    dataBindings: [],
  },
  allowedTools: ["compute_vat_recovery"],
  maxToolLoops: 2,
  operations: [
    {
      key: "post-gl",
      label: "Post to GL",
      tone: "primary",
      effects: [
        { kind: "audit", action: "expense:vat:batched" },
        { kind: "set-trip-stage", stage: "post-gl" },
        { kind: "advance" },
      ],
    },
  ],
  tripStatusOnEnter: "completed",
  tripStatusOnComplete: "completed",
  nextStage: "post-gl",
};

const E_POST: StageSpec = {
  key: "post-gl",
  title: "Post to GL",
  persona: "Reconcile-03",
  humanView: "post-gl-card",
  promptTemplate: [
    "You are Reconcile-03 at the POST-GL stage.",
    "",
    "One line confirming the journal entry has been posted.",
    "",
    "End with:",
    "  <safiri:action call=\"finish-expense\" subject=\"{{trip.id}}\" label=\"Finish\"/>",
    "",
    VOICE_RULES,
  ].join("\n"),
  inputSchema: TRIP_CONTEXT_SCHEMA,
  outputContract: {
    requiredTags: ["action"],
    requiredActions: ["finish-expense"],
    dataBindings: [],
  },
  allowedTools: ["post_to_ledger"],
  maxToolLoops: 1,
  operations: [
    {
      key: "finish-expense",
      label: "Finish",
      tone: "primary",
      effects: [
        { kind: "audit", action: "expense:posted" },
        { kind: "set-trip-stage", stage: "done" },
        { kind: "advance" },
      ],
    },
  ],
  tripStatusOnEnter: "completed",
  tripStatusOnComplete: "completed",
  nextStage: "done",
};

/* ============================================================ */
/* Registries                                                    */
/* ============================================================ */

export const BOOKING_PIPELINE: StageSpec[] = [PLAN, APPROVE, SEARCH, BOOK, PAY, DISTRIBUTE];
export const EXPENSE_PIPELINE: StageSpec[] = [E_MATCH, E_RESOLVE, E_VAT, E_POST];

export const ALL_STAGES: Record<StageKey, StageSpec> = {
  plan: PLAN,
  "self-confirm": SELF_CONFIRM,
  approve: APPROVE,
  "finance-approve": FINANCE_APPROVE,
  search: SEARCH,
  book: BOOK,
  pay: PAY,
  distribute: DISTRIBUTE,
  match: E_MATCH,
  resolve: E_RESOLVE,
  "vat-batch": E_VAT,
  "post-gl": E_POST,
  done: { ...DISTRIBUTE, key: "done", operations: [...CHANGE_REQUEST_OPERATIONS], nextStage: "done" },
  cancelled: { ...DISTRIBUTE, key: "cancelled", operations: [], nextStage: "cancelled" },
};

export function pipelineForStage(stage: StageKey): "booking" | "expense" | null {
  if (stage === "self-confirm" || stage === "finance-approve") return "booking";
  if (BOOKING_PIPELINE.some((s) => s.key === stage)) return "booking";
  if (EXPENSE_PIPELINE.some((s) => s.key === stage)) return "expense";
  return null;
}

export function getStage(key: StageKey): StageSpec | undefined {
  return ALL_STAGES[key];
}

export function operationFor(stageKey: StageKey, opKey: string): OperationSpec | undefined {
  return getStage(stageKey)?.operations.find((o) => o.key === opKey);
}
