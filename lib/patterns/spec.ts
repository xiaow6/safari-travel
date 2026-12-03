/**
 * Pattern specs — the single source of truth for the 6 common flows.
 *
 * Goal of this file:
 *   - Define each pattern declaratively (steps, operations, state changes,
 *     audit action names, page kinds).
 *   - Be the contract the deterministic implementation MUST satisfy.
 *   - Be the contract the AI agent (when we wire it up later) MUST satisfy.
 *
 * The "happy path" sequence is encoded as `steps[i].operations[].nextState`.
 * Decision steps (approval queue, expense flag) have multiple operations
 * with different next states (approve vs decline, yes vs no).
 *
 * View kinds:
 *   trip-brief         — the editable trip brief (Step 1 of most patterns)
 *   qr-collect         — group QR/intake page (Pattern 03)
 *   booking-search     — flights/hotel/ground results
 *   compliance-check   — policy verdict + budget verdict
 *   approval-routing   — chain visual + status
 *   approval-decision  — manager's review page
 *   expense-reconcile  — receipt table + VAT
 *   change-flow        — 3-step change wizard
 *   distributed        — final confirmation card
 *   auto-stamp         — policy stamp output card (no full page)
 *   visa-expedite      — visa fast-track form
 */

import type { Trip, User } from "../db/schema";

export type StepKind =
  | "trip-brief"
  | "qr-collect"
  | "booking-search"
  | "compliance-check"
  | "approval-routing"
  | "approval-decision"
  | "expense-reconcile"
  | "change-flow"
  | "distributed"
  | "auto-stamp"
  | "visa-expedite";

export type OperationIntent =
  | "advance" // mark step done, move pointer forward
  | "resolve-choice" // resolve a needs-input step with a specific choice
  | "approval-decision"; // approve / decline a pending trip

export type StepState = "pending" | "running" | "needs-input" | "done" | "blocked";

export interface OperationSpec {
  /** Stable key for the operation, used by the API. */
  key: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
  intent: OperationIntent;
  /**
   * Effects that fire when this operation is invoked.
   * The advance handler runs these in order.
   */
  effects: EffectSpec[];
}

export type EffectSpec =
  | { kind: "advance-step" }
  | { kind: "set-task-status"; status: "running" | "needs-input" | "awaiting-approval" | "completed" }
  | { kind: "set-trip-status"; status: Trip["status"] }
  | { kind: "append-approval"; decision: "approve" | "approve-with-note" | "decline" | "auto"; approverHint: "self" | "manager" | "dept-head" | "cfo" | "ai" }
  | { kind: "audit"; action: string }
  | { kind: "resolve-receipt"; vendor: string; resolution: "business" | "personal" };

/**
 * Step contract — the four-way binding (prompt ↔ input ↔ output ↔ page).
 *
 * This is the heart of the system. For every step in every pattern we
 * MUST be able to answer:
 *
 *   1. PROMPT     — what system + user message do we feed the LLM?
 *   2. INPUT      — what JSON shape does the agent receive as ground
 *                   truth (trip draft, traveller profile, policy snapshot)?
 *   3. OUTPUT     — what DSL tags MUST appear, which `<safiri:action>`
 *                   buttons must be surfaced, which data slots are used?
 *   4. PAGE+PARSE — which React view renders the result, and which
 *                   data paths does it bind into?
 *
 * The deterministic engine in lib/patterns/engine.ts satisfies the
 * contract by emitting the canned `aiSay` text + the spec'd operations.
 * The future LLM-driven engine satisfies the same contract by prompting
 * GLM and parsing its DSL output. Either way the contract is the only
 * source of truth — the renderer doesn't care which engine produced it.
 */
export interface StepContract {
  /** Template fed to GLM. {{placeholders}} are filled from the input. */
  promptTemplate: string;
  /** JSON Schema describing the ground-truth context the agent receives. */
  inputSchema: Record<string, unknown>;
  /** Required output shape — both AI engines and the deterministic engine must satisfy it. */
  outputContract: {
    /** DSL tag types that MUST appear in the rendered output. */
    requiredTags: Array<"link" | "action" | "data" | "card" | "badge" | "choice">;
    /** Operation keys that MUST be surfaced as <safiri:action> buttons. */
    requiredActions: string[];
    /** Data slots the agent should fill via <safiri:data path="…"/>. */
    dataBindings: Array<{ path: string; format: "zar" | "pct" | "date" | "count" | "raw"; description: string }>;
  };
  /** Maximum tool-use loops the LLM is allowed before we time out. */
  maxToolLoops: number;
  /** Tools the LLM is allowed to call. Empty = no tool use; text-only step. */
  allowedTools: string[];
}

export interface StepSpec {
  key: string;
  title: string;
  agent: string;
  /** Which page renders on the right pane. */
  view: StepKind;
  /** State when the task first enters this step. */
  initialState: "running" | "needs-input" | "pending";
  /** Deterministic narrative the AI emits at this step.
   *  The LLM agent will be prompted to produce *equivalent* DSL output. */
  aiSay: string;
  /** What the user can do on this step's page. Order matters for layout. */
  operations: OperationSpec[];
  /** Contract for the AI agent. */
  contract: StepContract;
}

export type PatternId = "01" | "02" | "03" | "04" | "05" | "06";

export interface PatternSpec {
  id: PatternId;
  title: string;
  summary: string;
  /** Example natural-language prompt that starts this pattern. */
  triggerExample: string;
  /** Sketch of the draft trip the seeder builds. */
  tripSeed: {
    destination: string;
    paxCount: number;
    initialStatus: Trip["status"];
    bookings: Array<{
      kind: "flight" | "hotel" | "ground" | "visa" | "meal";
      vendor: string;
      reference?: string;
      amountZar: number;
      vatZar: number;
      metadata?: Record<string, unknown>;
    }>;
  };
  steps: StepSpec[];
}

/* ============================================================ */
/* Reusable contract templates                                   */
/* ============================================================ */

const TRIP_INPUT_SCHEMA = {
  type: "object",
  properties: {
    trip: {
      type: "object",
      description: "Draft Trip per lib/db/schema.ts Trip type.",
    },
    traveller: { type: "object", description: "Resolved User record." },
    costCentre: { type: "object", description: "Resolved CostCentre with budget." },
  },
  required: ["trip", "traveller"],
} as const;

const BRIEF_CONTRACT = (advanceOp: string): StepContract => ({
  promptTemplate: [
    "You are the Trip-Brief agent. Read the supplied {{trip}}, {{traveller}}, and {{costCentre}} JSON.",
    "Produce a SafiriDSL summary that:",
    " - opens with a <safiri:card kind=\"info\" title=\"Trip plan\">…</safiri:card>",
    " - cites the all-in total via <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    " - includes a tone-coded <safiri:badge> per policy verdict (savanna=pass, rose=fail, amber=warn)",
    " - ends with <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Confirm brief · continue\"/>",
    "Do not invent IDs or prices not present in the input JSON.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "data", "badge", "action"],
    requiredActions: [advanceOp],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "All-in total in ZAR" },
      { path: "trip.destination", format: "raw", description: "Trip destination city" },
    ],
  },
  maxToolLoops: 4,
  allowedTools: ["lookup_user", "lookup_team", "lookup_cost_centre"],
});

const SEARCH_CONTRACT = (advanceOp: string): StepContract => ({
  promptTemplate: [
    "You are the Booking-Search agent. Call search_flights and search_hotels using the trip context.",
    "Read the returned fares and hotels. Pick the AI-preferred option (sorted by BEE then price).",
    "Output SafiriDSL with:",
    " - a <safiri:card kind=\"info\" title=\"Booking selected\">…</safiri:card> summarising the picks",
    " - the cart total via <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    " - savings badge if cheaper than default sort",
    " - <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Select & continue\"/>",
    "Never invent prices not returned by the tools.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "data", "action"],
    requiredActions: [advanceOp],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Cart all-in total" },
    ],
  },
  maxToolLoops: 6,
  allowedTools: ["search_flights", "search_hotels"],
});

const COMPLIANCE_CONTRACT = (advanceOp: string): StepContract => ({
  promptTemplate: [
    "You are Policy-02. Call evaluate_policy with the trip total + cost centre + traveller.",
    "Read every rule verdict. Output a SafiriDSL <safiri:card kind=\"policy-stamp\" title=\"Compliance check\">",
    "  ...with one <safiri:badge tone=\"…\"/> per rule (savanna/amber/rose).",
    "End with <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Continue\"/>",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "badge", "action"],
    requiredActions: [advanceOp],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Total" },
    ],
  },
  maxToolLoops: 3,
  allowedTools: ["evaluate_policy", "lookup_cost_centre"],
});

const APPROVAL_DECISION_CONTRACT = (approveOp: string, declineOp: string): StepContract => ({
  promptTemplate: [
    "You are Approval-01 presenting a pending decision to the human approver.",
    "Look up traveller history + budget impact, then output SafiriDSL with:",
    " - <safiri:card kind=\"info\" title=\"Decision\">…</safiri:card> with the recommendation badge",
    " - budget impact via <safiri:data path=\"costCentre.remainingZarFy\" format=\"zar\"/>",
    " - TWO action buttons:",
    "     <safiri:action call=\"" + approveOp + "\" subject=\"{{trip.id}}\" label=\"Approve\"/>",
    "     <safiri:action call=\"" + declineOp + "\" subject=\"{{trip.id}}\" label=\"Decline\"/>",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "badge", "action", "data"],
    requiredActions: [approveOp, declineOp],
    dataBindings: [
      { path: "costCentre.remainingZarFy", format: "zar", description: "CC remaining ZAR after this trip" },
    ],
  },
  maxToolLoops: 4,
  allowedTools: ["lookup_user", "lookup_cost_centre", "route_approval"],
});

const AUTO_STAMP_CONTRACT = (advanceOp: string, ruleId: string): StepContract => ({
  promptTemplate: [
    "Output a SafiriDSL <safiri:card kind=\"policy-stamp\" title=\"Auto-approved\"> citing rule " + ruleId + ".",
    "Include badges for the rule id and a <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Continue\"/>.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "badge", "action"],
    requiredActions: [advanceOp],
    dataBindings: [],
  },
  maxToolLoops: 1,
  allowedTools: [],
});

const QR_COLLECT_CONTRACT = (advanceOp: string): StepContract => ({
  promptTemplate: [
    "You are Intake-01. The trip has multiple travellers. Output a SafiriDSL <safiri:card>",
    "describing how many of them have submitted ID/passport, with savanna/amber/rose badges per status.",
    "End with <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Continue\"/>.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "badge", "action"],
    requiredActions: [advanceOp],
    dataBindings: [],
  },
  maxToolLoops: 2,
  allowedTools: ["lookup_team"],
});

const EXPENSE_MATCH_CONTRACT = (advanceOp: string): StepContract => ({
  promptTemplate: [
    "You are Reconcile-03. Call list_receipts and compute_vat_recovery.",
    "Output a SafiriDSL <safiri:card> summarising: total spend, VAT recoverable, and flagged-count.",
    "<safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Review the flag\"/>",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "data", "action"],
    requiredActions: [advanceOp],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Total spend" },
    ],
  },
  maxToolLoops: 4,
  allowedTools: ["list_receipts", "compute_vat_recovery"],
});

const EXPENSE_FLAG_CONTRACT = (yesOp: string, noOp: string): StepContract => ({
  promptTemplate: [
    "You are Reconcile-03 resolving one flagged receipt. Read the receipt's vendor + amount.",
    "Output a SafiriDSL <safiri:choice prompt=\"Was the {{vendor}} charge business?\"",
    "options=\"" + yesOp + ":Business," + noOp + ":Personal\"/>.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["choice"],
    requiredActions: [],
    dataBindings: [],
  },
  maxToolLoops: 2,
  allowedTools: ["list_receipts"],
});

const SIMPLE_ADVANCE_CONTRACT = (advanceOp: string, label = "Continue"): StepContract => ({
  promptTemplate: [
    "Output a SafiriDSL <safiri:card kind=\"info\">…</safiri:card> describing what just happened,",
    "with <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"" + label + "\"/>.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "action"],
    requiredActions: [advanceOp],
    dataBindings: [],
  },
  maxToolLoops: 1,
  allowedTools: [],
});

const DISTRIBUTE_CONTRACT = (advanceOp: string): StepContract => ({
  promptTemplate: [
    "You are Care-02. Output a SafiriDSL <safiri:card kind=\"confirmation\" title=\"Done\">",
    "with the final trip total via <safiri:data path=\"trip.totalZar\" format=\"zar\"/>",
    "and a <safiri:link to=\"/trips/{{trip.id}}\">View trip</safiri:link>.",
    "End with <safiri:action call=\"" + advanceOp + "\" subject=\"{{task.id}}\" label=\"Close task\"/>.",
  ].join("\n"),
  inputSchema: TRIP_INPUT_SCHEMA,
  outputContract: {
    requiredTags: ["card", "data", "link", "action"],
    requiredActions: [advanceOp],
    dataBindings: [
      { path: "trip.totalZar", format: "zar", description: "Final trip total" },
    ],
  },
  maxToolLoops: 1,
  allowedTools: [],
});

/* ============================================================ */
/* Pattern 01 — self-book within budget                          */
/* ============================================================ */

const PATTERN_01: PatternSpec = {
  id: "01",
  title: "Day-trip to Durban · solo · self-approved",
  summary: "4 steps · zero human approval · ≈40 seconds",
  triggerExample: "Quick day-trip to Durban tomorrow for the customer meeting.",
  tripSeed: {
    destination: "Durban",
    paxCount: 1,
    initialStatus: "draft",
    bookings: [
      { kind: "flight", vendor: "FlySafair", reference: "FA204", amountZar: 920, vatZar: 120, metadata: { dep: "06:00", from: "JNB", to: "DUR" } },
      { kind: "flight", vendor: "FlySafair", reference: "FA245", amountZar: 920, vatZar: 120, metadata: { dep: "19:30", from: "DUR", to: "JNB" } },
    ],
  },
  steps: [
    {
      key: "brief",
      title: "Trip brief drafted",
      agent: "Booking-04A",
      view: "trip-brief",
      initialState: "running",
      aiSay: "Got it. Day trip Durban tomorrow, just you. Two viable FlySafair round-trips, both well under your Tier 2 self-cap of R 12k. Drafting brief for confirmation.",
      operations: [
        {
          key: "confirm-brief",
          label: "Confirm brief · continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:brief:confirm" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: BRIEF_CONTRACT("confirm-brief"),
    },
    {
      key: "search",
      title: "Best combo found",
      agent: "Booking-04A",
      view: "booking-search",
      initialState: "running",
      aiSay: "Cheapest sensible combo: FA204 06:00 out + FA245 19:30 back. Total R 1 840. Within self-cap.",
      operations: [
        {
          key: "select-flights",
          label: "Select & continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:booking:select" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SEARCH_CONTRACT("select-flights"),
    },
    {
      key: "auto-approve",
      title: "Auto-approved",
      agent: "Approval-01",
      view: "auto-stamp",
      initialState: "running",
      aiSay: "Auto-approved. Rule R02-domestic-self-cap matched (≤ R 12k + within policy + Tier 2). Logged to Audit Ledger.",
      operations: [
        {
          key: "ack-auto-approve",
          label: "Continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "append-approval", decision: "auto", approverHint: "ai" },
            { kind: "set-trip-status", status: "approved" },
            { kind: "audit", action: "approval:auto" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: AUTO_STAMP_CONTRACT("ack-auto-approve", "R02-domestic-self-cap"),
    },
    {
      key: "distribute",
      title: "Booked & distributed",
      agent: "Care-02",
      view: "distributed",
      initialState: "running",
      aiSay: "Both flights booked. R 1 840 charged to corporate card. Calendar invite sent. Care-02 watching FA204 for delays.",
      operations: [
        {
          key: "close-task",
          label: "Close task",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "booked" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "trip:distribute" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: DISTRIBUTE_CONTRACT("close-task"),
    },
  ],
};

/* ============================================================ */
/* Pattern 02 — over-policy biz class                            */
/* ============================================================ */

const PATTERN_02: PatternSpec = {
  id: "02",
  title: "Lagos · AfCFTA · business class (over policy)",
  summary: "7 steps · manager + CFO co-sign · ≈3 hours",
  triggerExample: "Need biz class to Lagos for AfCFTA — over my normal cap, but justified.",
  tripSeed: {
    destination: "Lagos",
    paxCount: 1,
    initialStatus: "draft",
    bookings: [
      { kind: "flight", vendor: "SAA", reference: "SA60", amountZar: 29880, vatZar: 3897, metadata: { class: "biz" } },
      { kind: "hotel", vendor: "Lagos Continental", amountZar: 8420, vatZar: 1098, metadata: { nights: 2 } },
      { kind: "visa", vendor: "SA High Commission", amountZar: 1200, vatZar: 0, metadata: { expedite: true } },
      { kind: "ground", vendor: "Bolt Corporate", amountZar: 1740, vatZar: 227, metadata: { transfers: 3 } },
    ],
  },
  steps: [
    {
      key: "brief",
      title: "Brief · with variance flag",
      agent: "Booking-04A",
      view: "trip-brief",
      initialState: "running",
      aiSay: "AfCFTA Summit Lagos, Wed → Fri, business class. Heads up: biz class is allowed for Tier 3 on 4h+ sectors, but pricing will push the total over your R 35k cap. Manager + CFO co-sign expected.",
      operations: [
        {
          key: "confirm-brief",
          label: "Confirm brief · continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:brief:confirm" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: BRIEF_CONTRACT("confirm-brief"),
    },
    {
      key: "search",
      title: "Best biz options",
      agent: "Booking-04A",
      view: "booking-search",
      initialState: "running",
      aiSay: "Cheapest viable biz fare: SAA SA60 14:55 · 4h 30m direct · R 29 880 (BEE L1, corporate rate −8%). Total all-in R 41 240. R 6 240 over cap.",
      operations: [
        {
          key: "select-flights",
          label: "Select & continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:booking:select" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SEARCH_CONTRACT("select-flights"),
    },
    {
      key: "visa",
      title: "Visa expedite started",
      agent: "Visa-01",
      view: "visa-expedite",
      initialState: "running",
      aiSay: "Standard NG eVisa needs 7 days; travel is in 4. Started the diplomatic fast-track via SA High Commission (R 1 200, 48h). Need a passport biodata photo from the traveller.",
      operations: [
        {
          key: "ack-visa",
          label: "Continue · compliance check",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "visa:expedite:start" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SIMPLE_ADVANCE_CONTRACT("ack-visa", "Continue · compliance check"),
    },
    {
      key: "compliance",
      title: "Compliance check · 1 variance",
      agent: "Policy-02",
      view: "compliance-check",
      initialState: "running",
      aiSay: "1 line over policy. Class allowed for Tier 3 on 4h+. Total R 41 240 > R 35k cap (+18%). BEE L1 carrier. Drafted justification memo.",
      operations: [
        {
          key: "submit-for-approval",
          label: "Submit for approval",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "awaiting-approval" },
            { kind: "set-task-status", status: "awaiting-approval" },
            { kind: "audit", action: "trip:submit" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: COMPLIANCE_CONTRACT("submit-for-approval"),
    },
    {
      key: "approval-mgr",
      title: "Routed to direct manager",
      agent: "Approval-01",
      view: "approval-routing",
      initialState: "needs-input",
      aiSay: "Routed to L. Tshabalala. She has the booking cart, the compliance check, your history, and a recommendation: approve (87% confidence).",
      operations: [
        {
          key: "approve-mgr",
          label: "Approve (manager) · routes to CFO",
          tone: "primary",
          intent: "approval-decision",
          effects: [
            { kind: "append-approval", decision: "approve-with-note", approverHint: "manager" },
            { kind: "audit", action: "approval:manager" },
            { kind: "advance-step" },
          ],
        },
        {
          key: "decline-mgr",
          label: "Decline",
          tone: "danger",
          intent: "approval-decision",
          effects: [
            { kind: "append-approval", decision: "decline", approverHint: "manager" },
            { kind: "set-trip-status", status: "cancelled" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "approval:decline" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: APPROVAL_DECISION_CONTRACT("approve-mgr", "decline-mgr"),
    },
    {
      key: "approval-cfo",
      title: "Routed to CFO (deputy)",
      agent: "Approval-01",
      view: "approval-decision",
      initialState: "needs-input",
      aiSay: "Manager approved. Now at deputy CFO for co-sign (total > R 38k). Self-approval block detected on CFO step (M. Pieterse is the CFO himself).",
      operations: [
        {
          key: "approve-cfo",
          label: "Approve (CFO)",
          tone: "primary",
          intent: "approval-decision",
          effects: [
            { kind: "append-approval", decision: "approve", approverHint: "cfo" },
            { kind: "set-trip-status", status: "approved" },
            { kind: "audit", action: "approval:cfo" },
            { kind: "advance-step" },
          ],
        },
        {
          key: "decline-cfo",
          label: "Decline",
          tone: "danger",
          intent: "approval-decision",
          effects: [
            { kind: "append-approval", decision: "decline", approverHint: "cfo" },
            { kind: "set-trip-status", status: "cancelled" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "approval:decline" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: APPROVAL_DECISION_CONTRACT("approve-cfo", "decline-cfo"),
    },
    {
      key: "execute",
      title: "Execute on approval",
      agent: "Care-02",
      view: "distributed",
      initialState: "running",
      aiSay: "Executing: SAA biz booked, hotel confirmed, visa application submitted, Bolt pre-booked, corporate card charged, calendar updated.",
      operations: [
        {
          key: "close-task",
          label: "Close task",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "booked" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "trip:distribute" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: DISTRIBUTE_CONTRACT("close-task"),
    },
  ],
};

/* ============================================================ */
/* Pattern 03 — group trip + QR collection                       */
/* ============================================================ */

const PATTERN_03: PatternSpec = {
  id: "03",
  title: "Group trip · 5 people · Cape Town for FSCA",
  summary: "6 steps · multi-traveller · manager sign-off",
  triggerExample: "Take 5 of my Risk team to Cape Town for the FSCA quarterly review.",
  tripSeed: {
    destination: "Cape Town",
    paxCount: 5,
    initialStatus: "draft",
    bookings: [
      { kind: "flight", vendor: "FlySafair", reference: "FA213/FA216", amountZar: 12420, vatZar: 1620, metadata: { pax: 5 } },
      { kind: "hotel", vendor: "Radisson Red V&A", amountZar: 16080, vatZar: 2097, metadata: { rooms: 3, nights: 2 } },
      { kind: "ground", vendor: "Bolt Corporate", amountZar: 1360, vatZar: 177, metadata: { transfers: 4 } },
    ],
  },
  steps: [
    {
      key: "brief",
      title: "Trip brief drafted",
      agent: "Booking-04A",
      view: "trip-brief",
      initialState: "running",
      aiSay: "3-day group trip for 5 people from your Risk team to CPT for FSCA review, Tue 19 → Thu 21 May. Est R 42 500 (over Tier 3 self-cap — will route to L. Tshabalala).",
      operations: [
        {
          key: "confirm-brief",
          label: "Confirm brief · continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:brief:confirm" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: BRIEF_CONTRACT("confirm-brief"),
    },
    {
      key: "qr-collect",
      title: "Passenger details from team",
      agent: "Intake-01",
      view: "qr-collect",
      initialState: "needs-input",
      aiSay: "Sent each colleague the intake form via WhatsApp + email. 2 of 4 submitted (Lerato, Thabo). Want me to wait or proceed with provisional bookings?",
      operations: [
        {
          key: "proceed-partial",
          label: "Continue · proceed with partial set",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "intake:proceed" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: QR_COLLECT_CONTRACT("proceed-partial"),
    },
    {
      key: "search",
      title: "Search & shortlist",
      agent: "Booking-04A",
      view: "booking-search",
      initialState: "running",
      aiSay: "FlySafair return (5 seats together) + Radisson Red V&A (3 rooms × 2 nts) + 4 Bolt transfers = R 38 240. R 4 260 saved vs default ranking.",
      operations: [
        {
          key: "submit-for-approval",
          label: "Submit for approval",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "awaiting-approval" },
            { kind: "set-task-status", status: "awaiting-approval" },
            { kind: "audit", action: "trip:submit" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SEARCH_CONTRACT("submit-for-approval"),
    },
    {
      key: "compliance",
      title: "Policy & budget validation",
      agent: "Policy-02",
      view: "compliance-check",
      initialState: "running",
      aiSay: "24 rules · all green. Within team budget. FlySafair BEE L1. R 4 982 VAT recoverable. One routing trigger: group total > R 35k → manager.",
      operations: [
        {
          key: "ack-compliance",
          label: "Continue · route to manager",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "compliance:pass" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: COMPLIANCE_CONTRACT("ack-compliance"),
    },
    {
      key: "approval",
      title: "Manager decision",
      agent: "Approval-01",
      view: "approval-decision",
      initialState: "needs-input",
      aiSay: "Routed to L. Tshabalala with the cart + compliance check + your team's faces + my recommendation: approve (87% confidence). Typical reply 47 min.",
      operations: [
        {
          key: "approve",
          label: "Approve",
          tone: "primary",
          intent: "approval-decision",
          effects: [
            { kind: "append-approval", decision: "approve", approverHint: "manager" },
            { kind: "set-trip-status", status: "approved" },
            { kind: "audit", action: "approval:manager" },
            { kind: "advance-step" },
          ],
        },
        {
          key: "decline",
          label: "Decline",
          tone: "danger",
          intent: "approval-decision",
          effects: [
            { kind: "append-approval", decision: "decline", approverHint: "manager" },
            { kind: "set-trip-status", status: "cancelled" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "approval:decline" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: APPROVAL_DECISION_CONTRACT("approve", "decline"),
    },
    {
      key: "distribute",
      title: "Confirm bookings · distribute",
      agent: "Care-02",
      view: "distributed",
      initialState: "running",
      aiSay: "Booking 5 FlySafair seats, 3 Radisson rooms, 4 Bolt transfers. Distributing per-traveller itineraries via WhatsApp + email + calendar.",
      operations: [
        {
          key: "close-task",
          label: "Close task",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "booked" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "trip:distribute" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: DISTRIBUTE_CONTRACT("close-task"),
    },
  ],
};

/* ============================================================ */
/* Pattern 04 — book on behalf                                   */
/* ============================================================ */

const PATTERN_04: PatternSpec = {
  id: "04",
  title: "Booking on behalf · M. Pieterse → London",
  summary: "4 steps · auto-approved via on-behalf permission",
  triggerExample: "Book Mandla to London next Tuesday, Claridge's, biz class.",
  tripSeed: {
    destination: "London",
    paxCount: 1,
    initialStatus: "draft",
    bookings: [
      { kind: "flight", vendor: "BA", reference: "BA54", amountZar: 78400, vatZar: 10226, metadata: { class: "biz" } },
      { kind: "hotel", vendor: "Claridge's", amountZar: 37200, vatZar: 4854, metadata: { nights: 3 } },
      { kind: "ground", vendor: "Heathrow Express", amountZar: 1800, vatZar: 235, metadata: { transfers: 2 } },
    ],
  },
  steps: [
    {
      key: "brief",
      title: "Acting on behalf of M. Pieterse",
      agent: "Booking-04A",
      view: "trip-brief",
      initialState: "running",
      aiSay: "You're listed as M. Pieterse's EA with a book-on-behalf grant. Working from his profile (Tier 4 · BA Gold · prefers window · Halal). Booking goes under his policy, audit cites both of you.",
      operations: [
        {
          key: "confirm-brief",
          label: "Confirm brief · continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:brief:confirm" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: BRIEF_CONTRACT("confirm-brief"),
    },
    {
      key: "search",
      title: "Searched with senior prefs",
      agent: "Booking-04B",
      view: "booking-search",
      initialState: "running",
      aiSay: "BA biz LHR + Claridge's 3 nights + Heathrow Express = R 117 400. Within Tier 4 cap. BA Gold points: 18 240.",
      operations: [
        {
          key: "select-flights",
          label: "Select & continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "trip:booking:select" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SEARCH_CONTRACT("select-flights"),
    },
    {
      key: "auto-approve",
      title: "Auto-approved · on-behalf permission",
      agent: "Approval-01",
      view: "auto-stamp",
      initialState: "running",
      aiSay: "Auto-approved via grant PRM-1284. Two audit entries: booker (N. Khumalo) and traveller (M. Pieterse).",
      operations: [
        {
          key: "ack-auto-approve",
          label: "Continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "append-approval", decision: "auto", approverHint: "ai" },
            { kind: "set-trip-status", status: "approved" },
            { kind: "audit", action: "approval:on-behalf" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: AUTO_STAMP_CONTRACT("ack-auto-approve", "PRM-1284 on-behalf grant"),
    },
    {
      key: "distribute",
      title: "Booked · dual notify",
      agent: "Care-02",
      view: "distributed",
      initialState: "running",
      aiSay: "R 117 400 charged. Mandla gets the itinerary + 6h override window. You (EA) get receipts cc'd.",
      operations: [
        {
          key: "close-task",
          label: "Close task",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "booked" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "trip:distribute" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: DISTRIBUTE_CONTRACT("close-task"),
    },
  ],
};

/* ============================================================ */
/* Pattern 05 — mid-trip change                                  */
/* ============================================================ */

const PATTERN_05: PatternSpec = {
  id: "05",
  title: "Trip change · CPT return moved to Sat",
  summary: "3 steps · auto-approved (under R 5k delta)",
  triggerExample: "My Wed FSCA meeting moved to Friday — push the return to Sat morning.",
  tripSeed: {
    destination: "Cape Town",
    paxCount: 1,
    initialStatus: "approved", // change starts on an existing approved trip
    bookings: [
      { kind: "flight", vendor: "FlySafair", reference: "FA218", amountZar: 1480, vatZar: 193, metadata: { changeFor: "FA216" } },
      { kind: "hotel", vendor: "Radisson Red V&A", amountZar: 5800, vatZar: 757, metadata: { extraNights: 2 } },
    ],
  },
  steps: [
    {
      key: "diff",
      title: "Change scoped",
      agent: "Disrupt-01",
      view: "change-flow",
      initialState: "running",
      aiSay: "Found your CPT trip SF-29481. Diff: cancel FA216 Thu return → book Sat 14:25, extend Radisson by 2 nights.",
      operations: [
        {
          key: "confirm-diff",
          label: "Search change options",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "change:scope" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SIMPLE_ADVANCE_CONTRACT("confirm-diff", "Search change options"),
    },
    {
      key: "options",
      title: "Three options ranked",
      agent: "Booking-04A",
      view: "booking-search",
      initialState: "running",
      aiSay: "Recommended: FA218 Sat 14:25 + 2 extra nights Radisson. Delta +R 3 320. Under R 5k auto-approve cap.",
      operations: [
        {
          key: "confirm-option",
          label: "Confirm change · execute",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "append-approval", decision: "auto", approverHint: "ai" },
            { kind: "audit", action: "change:auto-approve" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SEARCH_CONTRACT("confirm-option"),
    },
    {
      key: "execute",
      title: "Executed in one shot",
      agent: "Care-02",
      view: "distributed",
      initialState: "running",
      aiSay: "Done. Cancelled FA216 (refund R 480). Booked FA218. Extended hotel. Calendar updated. Notified L. Mthembu (Wed dinner moved to Fri).",
      operations: [
        {
          key: "close-task",
          label: "Close task",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-trip-status", status: "booked" },
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "change:executed" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: DISTRIBUTE_CONTRACT("close-task"),
    },
  ],
};

/* ============================================================ */
/* Pattern 06 — expense + VAT reconciliation                     */
/* ============================================================ */

const PATTERN_06: PatternSpec = {
  id: "06",
  title: "Expense reconcile · Joburg trip · 14 receipts",
  summary: "4 steps · 1 flag pending review",
  triggerExample: "Finalise expenses from last week's Joburg trip.",
  tripSeed: {
    destination: "Johannesburg",
    paxCount: 1,
    initialStatus: "completed",
    bookings: [],
  },
  steps: [
    {
      key: "match",
      title: "Auto-matched 13/14",
      agent: "Reconcile-03",
      view: "expense-reconcile",
      initialState: "running",
      aiSay: "14 receipts. 13 matched. R 9 184 total · R 9 108 on corporate card. One unclear: Truth Coffee R 76 on personal card, no meeting on calendar.",
      operations: [
        {
          key: "review-flag",
          label: "Review the flag",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "expense:auto-match" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: EXPENSE_MATCH_CONTRACT("review-flag"),
    },
    {
      key: "flag",
      title: "Truth Coffee · business or personal?",
      agent: "Reconcile-03",
      view: "expense-reconcile",
      initialState: "needs-input",
      aiSay: "Tap Yes or No on the Truth Coffee row. Yes → it goes on the expense report. No → flagged for next payroll deduction.",
      operations: [
        {
          key: "flag-business",
          label: "Yes · business",
          tone: "primary",
          intent: "resolve-choice",
          effects: [
            { kind: "resolve-receipt", vendor: "Truth Coffee", resolution: "business" },
            { kind: "audit", action: "expense:resolve:business" },
            { kind: "advance-step" },
          ],
        },
        {
          key: "flag-personal",
          label: "No · personal",
          tone: "secondary",
          intent: "resolve-choice",
          effects: [
            { kind: "resolve-receipt", vendor: "Truth Coffee", resolution: "personal" },
            { kind: "audit", action: "expense:resolve:personal" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: EXPENSE_FLAG_CONTRACT("flag-business", "flag-personal"),
    },
    {
      key: "vat",
      title: "VAT batch prepared",
      agent: "Reconcile-03",
      view: "expense-reconcile",
      initialState: "running",
      aiSay: "Bundled 11 SARS-valid invoices into the Q3 VAT recovery pack. R 1 198 recoverable.",
      operations: [
        {
          key: "ack-vat",
          label: "Continue",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "audit", action: "vat:batch:add" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: SIMPLE_ADVANCE_CONTRACT("ack-vat", "Continue"),
    },
    {
      key: "post",
      title: "Posted to GL",
      agent: "Reconcile-03",
      view: "distributed",
      initialState: "running",
      aiSay: "Submitted. R 9 108 reconciled to corporate card. VAT slot reserved for the SARS Sep submission. Done.",
      operations: [
        {
          key: "close-task",
          label: "Close task",
          tone: "primary",
          intent: "advance",
          effects: [
            { kind: "set-task-status", status: "completed" },
            { kind: "audit", action: "expense:submit" },
            { kind: "advance-step" },
          ],
        },
      ],
      contract: DISTRIBUTE_CONTRACT("close-task"),
    },
  ],
};

/* ============================================================ */
/* Registry                                                      */
/* ============================================================ */

export const PATTERNS: Record<PatternId, PatternSpec> = {
  "01": PATTERN_01,
  "02": PATTERN_02,
  "03": PATTERN_03,
  "04": PATTERN_04,
  "05": PATTERN_05,
  "06": PATTERN_06,
};

export const ALL_PATTERNS: PatternSpec[] = [
  PATTERN_01, PATTERN_02, PATTERN_03, PATTERN_04, PATTERN_05, PATTERN_06,
];

/** Look up a step by its key within a pattern. */
export function stepByKey(pattern: PatternSpec, key: string): StepSpec | undefined {
  return pattern.steps.find((s) => s.key === key);
}

/** Look up an operation by composite (pattern, step, op) keys. */
export function operationByKey(
  patternId: PatternId,
  stepKey: string,
  opKey: string,
): { pattern: PatternSpec; step: StepSpec; op: OperationSpec } | null {
  const pattern = PATTERNS[patternId];
  if (!pattern) return null;
  const step = stepByKey(pattern, stepKey);
  if (!step) return null;
  const op = step.operations.find((o) => o.key === opKey);
  if (!op) return null;
  return { pattern, step, op };
}

/** Choose initiator user for a pattern. */
export function defaultInitiator(pattern: PatternSpec, users: User[]): User | undefined {
  // Use Sipho for patterns owned by him, Naledi for the on-behalf one.
  if (pattern.id === "04") return users.find((u) => u.firstName === "Naledi") ?? users[0];
  return users.find((u) => u.id === "USR-sipho") ?? users[0];
}
