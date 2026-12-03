/**
 * AI Agent Workforce — 14 mocked agents per spec §5.
 *
 * Each agent:
 *   - has a typed input/output contract
 *   - returns SafiriDSL text (parseable by lib/parser/dsl.ts)
 *   - emits an AiAgentRun + audit log entries
 *   - is deterministic given the same input (so 100-round tests are stable)
 *
 * The mock implementations are intentionally simple — they reproduce the
 * shape, the tool-call trace, and the DSL the real LLM-driven version
 * would emit. Swapping in Anthropic calls is a one-line change inside
 * `runAgent()`.
 */

import { appendAudit, db, newId } from "../db/store";
import type { AiAgentRun, AiToolCall, Trip, User } from "../db/schema";
import { systemPromptFor, type AgentName } from "./prompts";

/** Generic agent invocation. Records a run, persists, returns DSL text. */
export interface AgentInput {
  agent: AgentName;
  taskId: string;
  stepIdx: number;
  context: Record<string, unknown>;
}

export interface AgentResult {
  run: AiAgentRun;
  dsl: string;
}

export async function runAgent(input: AgentInput): Promise<AgentResult> {
  const impl = agents[input.agent];
  if (!impl) throw new Error(`Unknown agent: ${input.agent}`);

  const startedAt = new Date().toISOString();
  const toolCalls: AiToolCall[] = [];
  const out = await impl({ ...input, tool: (fn, args, result, ok = true, ms = 1) => {
    toolCalls.push({ fn, args, result, ok, ms });
  } });

  const completedAt = new Date().toISOString();
  const run: AiAgentRun = {
    id: newId("RUN"),
    agent: input.agent,
    taskId: input.taskId,
    stepIdx: input.stepIdx,
    toolCalls,
    rawOutput: out,
    parsedDsl: null, // populated by callers if they want the parsed tree stored
    startedAt,
    completedAt,
    status: "done",
  };
  db.state.aiAgentRuns.push(run);
  appendAudit({
    orgId: db.state.organizations[0]?.id ?? "ORG-default",
    actorId: input.agent,
    actorKind: "ai",
    action: `agent:${input.agent}`,
    subjectKind: "task",
    subjectId: input.taskId,
    payload: { stepIdx: input.stepIdx, toolCount: toolCalls.length, ms: toolCalls.reduce((s, c) => s + c.ms, 0) },
  });
  return { run, dsl: out };
}

type Tool = (fn: string, args: Record<string, unknown>, result?: unknown, ok?: boolean, ms?: number) => void;
type AgentImpl = (input: AgentInput & { tool: Tool }) => Promise<string>;

const agents: Record<AgentName, AgentImpl> = {
  // ============================================================
  "Booking-04A": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("fares.search", { route: t.destination, pax: t.travellerIds.length }, "23 options", true, 240);
    tool("rate.lookup", { corp: "STDBANK" }, "FlySafair -8%", true, 80);
    tool("shortlist.rank", { prefs: "morning, BEE L1" }, "top 3", true, 20);
    return `I searched flights and ranked them. The pick: <safiri:badge tone="brand">AI pick</safiri:badge> FlySafair FA213 / FA216, 5 seats together, all morning, all economy — total <safiri:data path="trip.totalZar" format="zar"/>. That's <safiri:badge tone="savanna">R 4 260 saved</safiri:badge> vs the default sort because we prefer BEE L1 carriers. Pick another option, or <safiri:action call="confirm" subject="${t.id}" label="Confirm booking"/>.`;
  },

  "Booking-04B": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("hotels.search", { city: t.destination, rooms: t.travellerIds.length }, "18 options", true, 180);
    return `Hotel recommendation: <safiri:badge tone="brand">AI pick</safiri:badge> Radisson Red V&A — 350m from venue, Eskom backup confirmed, corporate rate −12%. <safiri:link to="/trips/${t.id}">Open trip</safiri:link> to swap.`;
  },

  // ============================================================
  "Visa-01": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("visa.check", { from: "ZA", to: t.destination }, "7d lead · CONFLICT", true, 60);
    tool("visa.expedite.start", { channel: "SA HC" }, "draft form", true, 90);
    return `Standard NG eVisa needs 7 days but travel is in 4. Started the diplomatic fast-track via SA High Commission (R 1 200, 48h). Need a clear passport biodata photo from the traveller — <safiri:action call="open-receipt" subject="${t.id}" label="Request passport photo"/>.`;
  },

  // ============================================================
  "Policy-02": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("policy.evaluate", { v: "2.4" }, "24/24 pass", true, 35);
    tool("budget.check", { cc: t.costCentreId }, "R 184k remaining", true, 12);
    return `<safiri:card kind="policy-stamp" title="Compliance check">All 24 rules passed. <safiri:badge tone="savanna">Within budget</safiri:badge> <safiri:badge tone="savanna">BEE Level 1</safiri:badge> <safiri:badge tone="savanna">VAT recoverable</safiri:badge> One routing trigger: group total over R 35k → manager sign-off next.</safiri:card>`;
  },

  // ============================================================
  "Approval-01": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("approval.route", { rule: "group_over_35k" }, "L. Tshabalala", true, 18);
    return `Routed to L. Tshabalala under flow v3.1. She has the booking cart, my compliance check, and a recommendation: approve (87% confidence). <safiri:link to="/approvals/${t.id}">Open approval</safiri:link> or <safiri:action call="nudge" subject="${t.id}" label="Nudge her"/>.`;
  },

  // ============================================================
  "Reconcile-03": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("card.fetch", { trip: t.id }, "14 txns", true, 90);
    tool("receipts.match", { trip: t.id }, "13/14 ok · 1 flag", true, 110);
    tool("vat.parse", {}, "11 SARS-valid", true, 60);
    return `I matched 13 of 14 receipts to the corporate card. One is unclear: Truth Coffee R 76 on personal card, no calendar meeting at that time. <safiri:choice prompt="Was the Truth Coffee charge business?" options="yes:Business,no:Personal"/>`;
  },

  // ============================================================
  "Negotiate-01": async ({ tool }) => {
    tool("rate.fetch", { carrier: "FlySafair" }, "-8% YTD", true, 15);
    return `Current corporate rate with FlySafair is -8% vs published. <safiri:badge tone="savanna">YTD: -8%</safiri:badge> Reviewing the Q3 escalator clause this week.`;
  },

  // ============================================================
  "Care-02": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("flights.status", { trip: t.id }, "FA213 on time", true, 22);
    tool("eskom.stage", {}, "stage 2 tonight", true, 18);
    return `<safiri:card kind="info" title="Care-02 watching">FA213 on time. CPT weather light rain Thu am. Hotel power backup confirmed (Eskom stage 2 tonight). Bolt 11:42 pickup booked. <safiri:link to="/trips/${t.id}">Trip detail</safiri:link></safiri:card>`;
  },

  // ============================================================
  "Carbon-01": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("carbon.calc", { route: t.destination, class: "eco" }, "248 kg CO2e", true, 8);
    return `Scope 3: ~248 kg CO2e total for this trip. <safiri:badge tone="savanna">Within budget</safiri:badge> <safiri:badge>King IV recorded</safiri:badge>`;
  },

  // ============================================================
  "Intake-01": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("intake.create", { trip: t.id }, "link issued", true, 20);
    tool("whatsapp.send", { count: t.travellerIds.length }, "delivered", true, 110);
    tool("intake.poll", {}, "2 of 4 done", false, 4);
    return `Sent the intake QR + WhatsApp links. 2 of 4 have submitted (Lerato, Thabo). Naledi viewed, Kgosi hasn't tapped. I'll auto-nudge after 2h, or you can <safiri:action call="nudge" subject="${t.id}" label="Nudge now"/>.`;
  },

  // ============================================================
  "Disrupt-01": async ({ context, tool }) => {
    const t = context.trip as Trip;
    tool("trips.diff", { trip: t.id }, "meeting moved Wed→Fri", true, 30);
    return `Detected the meeting moved from Wed to Fri. I'll: extend the hotel by 2 nights, swap the return to Sat morning. Estimated delta: <safiri:data path="trip.totalZar" format="zar"/>. <safiri:action call="confirm" subject="${t.id}" label="Apply change"/>`;
  },

  // ============================================================
  "Org-Map-01": async ({ tool }) => {
    tool("hris.fetch", {}, "1 758 users", true, 320);
    tool("approvals.history", {}, "9 421 trips", true, 280);
    return `Drafted 4 approval flows covering 97% of trips. Confidence on each: 96/94/91/88%. Lowest is the executive flow (88%) — please <safiri:link to="/onboarding/org">review the executive flow</safiri:link>.`;
  },

  // ============================================================
  "Policy-Doc-01": async ({ tool }) => {
    tool("pdf.parse", { pages: 72 }, "47 rules, 4 ambiguous", true, 2300);
    return `Extracted 47 structured rules from the 72-page policy. <safiri:badge tone="savanna">43 ready</safiri:badge> <safiri:badge tone="rose">4 ambiguous</safiri:badge> 2 rules conflict with the org inference draft — <safiri:link to="/onboarding/policy">resolve conflicts</safiri:link>.`;
  },

  // ============================================================
  "Migration-01": async ({ tool }) => {
    tool("navan.export", {}, "12 412 trips", true, 4800);
    return `Pulled 12 412 historical trips from Navan. <safiri:badge tone="savanna">11 980 migrated</safiri:badge> <safiri:badge tone="amber">432 need review</safiri:badge>`;
  },

  // ============================================================
  "Identity-01": async ({ tool }) => {
    tool("scim.poll", {}, "3 joins, 1 leave", true, 110);
    return `SCIM sync: 3 joins, 1 leave, 2 role changes. All written to audit. <safiri:badge tone="savanna">SCIM v2.0</safiri:badge>`;
  },
};

export { systemPromptFor };
