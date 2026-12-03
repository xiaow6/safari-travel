/**
 * Pattern executor — runs one of the 6 common business patterns end-to-end.
 *
 * Each pattern is a fixed sequence of agent invocations plus a few side
 * effects (create trip, append approval, write receipts, etc.). The
 * executor is the only piece of business logic the API routes call.
 *
 * Why we keep it deterministic:
 *   - 100-round smoke tests need stable assertions
 *   - audit log integrity tests verify hash chains across patterns
 *   - product demos must reproduce exactly the same numbers each run
 *
 * For real LLM execution, swap the body of each step with a call to
 * Anthropic + the matching prompt in lib/agents/prompts.ts. The
 * surface (PatternRun shape, audit emissions) does not change.
 */

import { runAgent } from "../agents";
import { appendAudit, db, newId } from "../db/store";
import type {
  AiTask,
  AiTaskStep,
  ApprovalDecision,
  BookingLeg,
  Receipt,
  Trip,
  User,
  VatInvoice,
} from "../db/schema";
import { parseDSL, type DSLNode } from "../parser/dsl";

export type PatternId = "01" | "02" | "03" | "04" | "05" | "06";

export interface PatternRun {
  pattern: PatternId;
  task: AiTask;
  trip?: Trip;
  parsedSteps: Array<{ idx: number; dsl: string; nodes: DSLNode[] }>;
}

export interface RunOptions {
  initiatorId: string; // user id starting the task
  prompt: string;
  /** Override the trip id for deterministic tests. */
  tripId?: string;
}

/** Run pattern N end-to-end against the current store. */
export async function runPattern(pattern: PatternId, opts: RunOptions): Promise<PatternRun> {
  const initiator = db.state.users.find((u) => u.id === opts.initiatorId);
  if (!initiator) throw new Error(`runPattern: unknown initiator ${opts.initiatorId}`);

  const taskId = newId("TASK");
  const task: AiTask = {
    id: taskId,
    orgId: initiator.orgId,
    pattern,
    initiatorId: initiator.id,
    userPrompt: opts.prompt,
    status: "running",
    currentStep: 0,
    totalSteps: 0,
    steps: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.state.aiTasks.push(task);

  appendAudit({
    orgId: initiator.orgId,
    actorId: initiator.id,
    actorKind: "human",
    action: "task:create",
    subjectKind: "task",
    subjectId: task.id,
    payload: { pattern, prompt: opts.prompt },
  });

  const builders: Record<PatternId, () => Promise<PatternRun>> = {
    "01": () => pattern01(task, initiator, opts),
    "02": () => pattern02(task, initiator, opts),
    "03": () => pattern03(task, initiator, opts),
    "04": () => pattern04(task, initiator, opts),
    "05": () => pattern05(task, initiator, opts),
    "06": () => pattern06(task, initiator, opts),
  };
  return builders[pattern]();
}

/* ============================================================ */

interface StepDef {
  idx: number;
  title: string;
  agent: string;
  context: Record<string, unknown>;
}

async function executeSteps(task: AiTask, steps: StepDef[]): Promise<PatternRun["parsedSteps"]> {
  const parsedSteps: PatternRun["parsedSteps"] = [];
  for (const def of steps) {
    const res = await runAgent({
      agent: def.agent as never,
      taskId: task.id,
      stepIdx: def.idx,
      context: def.context,
    });
    const nodes = parseDSL(res.dsl);
    const step: AiTaskStep = {
      idx: def.idx,
      title: def.title,
      agent: def.agent,
      state: "done",
      aiSay: res.dsl,
      thought: `Step ${def.idx + 1} executed by ${def.agent}`,
      toolCalls: res.run.toolCalls,
      output: nodes,
    };
    task.steps.push(step);
    task.currentStep = def.idx + 1;
    task.totalSteps = steps.length;
    task.updatedAt = new Date().toISOString();
    parsedSteps.push({ idx: def.idx, dsl: res.dsl, nodes });
  }
  return parsedSteps;
}

function makeTrip(initiator: User, pattern: PatternId, opts: RunOptions): Trip {
  const id = opts.tripId ?? newId("TRIP");
  const trip: Trip = {
    id,
    orgId: initiator.orgId,
    pattern,
    ownerId: initiator.id,
    travellerIds: [initiator.id],
    destination: "Cape Town",
    startDate: new Date(Date.now() + 7 * 86400000).toISOString(),
    endDate: new Date(Date.now() + 10 * 86400000).toISOString(),
    costCentreId: initiator.costCentreId,
    status: "draft",
    totalZar: 0,
    bookings: [],
    approvals: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.state.trips.push(trip);
  return trip;
}

function appendApproval(trip: Trip, decision: ApprovalDecision) {
  trip.approvals.push(decision);
  trip.updatedAt = new Date().toISOString();
  appendAudit({
    orgId: trip.orgId,
    actorId: decision.approverId,
    actorKind: decision.decision === "auto" ? "ai" : "human",
    action: `approval:${decision.decision}`,
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { stepId: decision.stepId },
  });
}

function addBooking(trip: Trip, b: BookingLeg) {
  trip.bookings.push(b);
  trip.totalZar += b.amountZar;
  appendAudit({
    orgId: trip.orgId,
    actorId: "Booking-04A",
    actorKind: "ai",
    action: `booking:${b.kind}`,
    subjectKind: "trip",
    subjectId: trip.id,
    payload: { vendor: b.vendor, amountZar: b.amountZar },
  });
}

/* ============================================================ */
/* PATTERN 01 — self-book within budget                          */
/* ============================================================ */

async function pattern01(task: AiTask, initiator: User, opts: RunOptions): Promise<PatternRun> {
  const trip = makeTrip(initiator, "01", opts);
  trip.destination = "Durban";

  addBooking(trip, {
    kind: "flight",
    vendor: "FlySafair",
    reference: "FA204",
    amountZar: 920,
    vatZar: 120,
    metadata: { dep: "06:00", from: "JNB", to: "DUR" },
  });
  addBooking(trip, {
    kind: "flight",
    vendor: "FlySafair",
    reference: "FA245",
    amountZar: 920,
    vatZar: 120,
    metadata: { dep: "19:30", from: "DUR", to: "JNB" },
  });

  const parsed = await executeSteps(task, [
    { idx: 0, title: "Brief drafted", agent: "Booking-04A", context: { trip } },
    { idx: 1, title: "Compliance check", agent: "Policy-02", context: { trip } },
    { idx: 2, title: "Auto-approved", agent: "Approval-01", context: { trip } },
    { idx: 3, title: "Confirmed", agent: "Care-02", context: { trip } },
  ]);

  appendApproval(trip, {
    stepId: "s-auto",
    approverId: "Approval-01",
    decision: "auto",
    decidedAt: new Date().toISOString(),
  });
  trip.status = "booked";
  task.status = "completed";

  return { pattern: "01", task, trip, parsedSteps: parsed };
}

/* ============================================================ */
/* PATTERN 02 — request approval, then AI books                  */
/* ============================================================ */

async function pattern02(task: AiTask, initiator: User, opts: RunOptions): Promise<PatternRun> {
  const trip = makeTrip(initiator, "02", opts);
  trip.destination = "Lagos";

  addBooking(trip, {
    kind: "flight",
    vendor: "SAA",
    reference: "SA60",
    amountZar: 29880,
    vatZar: 3897,
    metadata: { class: "biz" },
  });
  addBooking(trip, {
    kind: "hotel",
    vendor: "Lagos Continental",
    amountZar: 8420,
    vatZar: 1098,
    metadata: { nights: 2 },
  });
  addBooking(trip, {
    kind: "visa",
    vendor: "SA High Commission",
    amountZar: 1200,
    vatZar: 0,
    metadata: { expedite: true },
  });
  addBooking(trip, {
    kind: "ground",
    vendor: "Bolt Corporate",
    amountZar: 1740,
    vatZar: 227,
    metadata: { transfers: 3 },
  });

  const parsed = await executeSteps(task, [
    { idx: 0, title: "Brief · with variance flag", agent: "Booking-04A", context: { trip } },
    { idx: 1, title: "Visa expedite started", agent: "Visa-01", context: { trip } },
    { idx: 2, title: "Compliance check", agent: "Policy-02", context: { trip } },
    { idx: 3, title: "Routed to manager + CFO", agent: "Approval-01", context: { trip } },
  ]);

  // Manager approves; CFO co-sign pending.
  appendApproval(trip, {
    stepId: "s-mgr",
    approverId: "USR-tshabalala",
    decision: "approve-with-note",
    note: "AfCFTA strategically important. Biz class fine this time.",
    decidedAt: new Date().toISOString(),
  });
  trip.status = "awaiting-approval";
  task.status = "awaiting-approval";

  return { pattern: "02", task, trip, parsedSteps: parsed };
}

/* ============================================================ */
/* PATTERN 03 — group trip + QR collection                       */
/* ============================================================ */

async function pattern03(task: AiTask, initiator: User, opts: RunOptions): Promise<PatternRun> {
  const trip = makeTrip(initiator, "03", opts);
  trip.destination = "Cape Town";
  // 5 travellers — initiator + 4 teammates from same department.
  const teammates = db.state.users
    .filter((u) => u.department === initiator.department && u.id !== initiator.id)
    .slice(0, 4);
  trip.travellerIds = [initiator.id, ...teammates.map((u) => u.id)];

  addBooking(trip, {
    kind: "flight",
    vendor: "FlySafair",
    reference: "FA213/FA216",
    amountZar: 12420,
    vatZar: 1620,
    metadata: { pax: 5 },
  });
  addBooking(trip, {
    kind: "hotel",
    vendor: "Radisson Red V&A",
    amountZar: 16080,
    vatZar: 2097,
    metadata: { rooms: 3, nights: 2 },
  });
  addBooking(trip, {
    kind: "ground",
    vendor: "Bolt Corporate",
    amountZar: 1360,
    vatZar: 177,
    metadata: { transfers: 4 },
  });

  const parsed = await executeSteps(task, [
    { idx: 0, title: "Trip brief drafted", agent: "Booking-04A", context: { trip } },
    { idx: 1, title: "Intake from team", agent: "Intake-01", context: { trip } },
    { idx: 2, title: "Search & shortlist", agent: "Booking-04A", context: { trip } },
    { idx: 3, title: "Compliance check", agent: "Policy-02", context: { trip } },
    { idx: 4, title: "Route to manager", agent: "Approval-01", context: { trip } },
    { idx: 5, title: "Care watching", agent: "Care-02", context: { trip } },
  ]);

  trip.status = "awaiting-approval";
  task.status = "awaiting-approval";

  return { pattern: "03", task, trip, parsedSteps: parsed };
}

/* ============================================================ */
/* PATTERN 04 — book on behalf                                   */
/* ============================================================ */

async function pattern04(task: AiTask, initiator: User, opts: RunOptions): Promise<PatternRun> {
  const trip = makeTrip(initiator, "04", opts);
  trip.destination = "London";
  const target = db.state.users.find((u) => u.id === "USR-mandla") ?? initiator;
  trip.travellerIds = [target.id];
  trip.ownerId = target.id;

  addBooking(trip, {
    kind: "flight",
    vendor: "BA",
    reference: "BA54",
    amountZar: 78400,
    vatZar: 10226,
    metadata: { class: "biz" },
  });
  addBooking(trip, {
    kind: "hotel",
    vendor: "Claridge's",
    amountZar: 37200,
    vatZar: 4854,
    metadata: { nights: 3 },
  });
  addBooking(trip, {
    kind: "ground",
    vendor: "Heathrow Express",
    amountZar: 1800,
    vatZar: 235,
    metadata: { transfers: 2 },
  });

  const parsed = await executeSteps(task, [
    { idx: 0, title: "Profile switch", agent: "Booking-04A", context: { trip, onBehalfOf: target.id } },
    { idx: 1, title: "Searched with senior prefs", agent: "Booking-04B", context: { trip } },
    { idx: 2, title: "Auto-approved · on-behalf permission", agent: "Approval-01", context: { trip } },
    { idx: 3, title: "Booked · dual notify", agent: "Care-02", context: { trip } },
  ]);

  appendApproval(trip, {
    stepId: "s-on-behalf",
    approverId: "Approval-01",
    decision: "auto",
    decidedAt: new Date().toISOString(),
  });
  trip.status = "booked";
  task.status = "completed";

  return { pattern: "04", task, trip, parsedSteps: parsed };
}

/* ============================================================ */
/* PATTERN 05 — mid-trip change                                  */
/* ============================================================ */

async function pattern05(task: AiTask, initiator: User, opts: RunOptions): Promise<PatternRun> {
  const trip = makeTrip(initiator, "05", opts);
  trip.destination = "Cape Town";
  trip.totalZar = 7800; // existing
  // Change deltas
  addBooking(trip, {
    kind: "flight",
    vendor: "FlySafair",
    reference: "FA218",
    amountZar: 1480,
    vatZar: 193,
    metadata: { changeFor: "FA216" },
  });
  addBooking(trip, {
    kind: "hotel",
    vendor: "Radisson Red V&A",
    amountZar: 5800,
    vatZar: 757,
    metadata: { extraNights: 2 },
  });

  const parsed = await executeSteps(task, [
    { idx: 0, title: "Change detected", agent: "Disrupt-01", context: { trip } },
    { idx: 1, title: "Options ranked", agent: "Booking-04A", context: { trip } },
    { idx: 2, title: "Executed in one shot", agent: "Care-02", context: { trip } },
  ]);

  appendApproval(trip, {
    stepId: "s-auto",
    approverId: "Approval-01",
    decision: "auto",
    decidedAt: new Date().toISOString(),
  });
  trip.status = "booked";
  task.status = "completed";

  return { pattern: "05", task, trip, parsedSteps: parsed };
}

/* ============================================================ */
/* PATTERN 06 — expense + VAT reconciliation                     */
/* ============================================================ */

async function pattern06(task: AiTask, initiator: User, opts: RunOptions): Promise<PatternRun> {
  // Create a "past" trip that has receipts attached.
  const trip = makeTrip(initiator, "06", opts);
  trip.destination = "Johannesburg";
  trip.status = "completed";
  trip.totalZar = 9184;

  // 14 receipts.
  const receiptsSeed: Array<Omit<Receipt, "id" | "tripId">> = [
    { vendor: "FlySafair · FA213", amountZar: 1480, vatZar: 192, date: "2026-05-10", category: "flight", status: "matched" },
    { vendor: "Uber · airport → office", amountZar: 412, vatZar: 53, date: "2026-05-10", category: "ground", status: "auto" },
    { vendor: "Radisson Sandton", amountZar: 2900, vatZar: 378, date: "2026-05-10", category: "hotel", status: "matched" },
    { vendor: "Test Kitchen · dinner", amountZar: 1290, vatZar: 167, date: "2026-05-10", category: "meals", status: "auto" },
    { vendor: "Uber · hotel → meeting", amountZar: 84, vatZar: 11, date: "2026-05-11", category: "ground", status: "matched" },
    { vendor: "Truth Coffee", amountZar: 76, vatZar: 10, date: "2026-05-11", category: "meals", status: "flag" },
    { vendor: "Hotel breakfast (extra)", amountZar: 320, vatZar: 41, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Mango · JE176 return", amountZar: 0, vatZar: 0, date: "2026-05-11", category: "flight", status: "matched" },
    { vendor: "Uber · office → airport", amountZar: 84, vatZar: 11, date: "2026-05-11", category: "ground", status: "matched" },
    { vendor: "Sandton City lunch", amountZar: 712, vatZar: 92, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Airport coffee", amountZar: 54, vatZar: 7, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Spar groceries (snacks)", amountZar: 198, vatZar: 26, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Cab tip", amountZar: 60, vatZar: 0, date: "2026-05-10", category: "ground", status: "matched" },
    { vendor: "Vodacom data top-up", amountZar: 60, vatZar: 8, date: "2026-05-10", category: "other", status: "matched" },
  ];
  for (const r of receiptsSeed) {
    const receipt: Receipt = { ...r, id: newId("RCPT"), tripId: trip.id };
    db.state.receipts.push(receipt);
    if (receipt.vatZar > 0 && receipt.status !== "flag") {
      const inv: VatInvoice = {
        id: newId("VAT"),
        tripId: trip.id,
        receiptId: receipt.id,
        amountZar: receipt.amountZar,
        vatZar: receipt.vatZar,
        sarsValid: receipt.vatZar >= 10 && receipt.amountZar >= 50,
        batchId: "Q3-2026",
      };
      db.state.vatInvoices.push(inv);
    }
  }

  const parsed = await executeSteps(task, [
    { idx: 0, title: "Auto-matched receipts", agent: "Reconcile-03", context: { trip } },
    { idx: 1, title: "Awaiting your call on the flag", agent: "Reconcile-03", context: { trip } },
    { idx: 2, title: "VAT batch prepared", agent: "Reconcile-03", context: { trip } },
    { idx: 3, title: "Posted to GL", agent: "Reconcile-03", context: { trip } },
  ]);

  task.status = "needs-input"; // Truth Coffee still needs human resolution

  return { pattern: "06", task, trip, parsedSteps: parsed };
}
