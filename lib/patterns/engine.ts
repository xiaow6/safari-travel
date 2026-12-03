/**
 * Pattern engine: drives the deterministic implementation of every
 * pattern strictly from the spec in lib/patterns/spec.ts.
 *
 * Two entry points:
 *   - startPattern(patternId, opts) — create AiTask + draft Trip, seed all
 *       steps from the spec. First step starts in its declared initial
 *       state; the rest are `pending`.
 *   - applyOperation(taskId, stepKey, opKey, opts) — apply the operation's
 *       effects (advance step, update task/trip status, append approvals,
 *       resolve receipts, write audit). Returns the updated task.
 *
 * The engine never inserts business logic that isn't named in the spec.
 * If the spec doesn't say "set-trip-status: approved" for an operation,
 * the operation can't do that. This is the rule that makes the AI-vs-
 * deterministic equivalence testable.
 */

import { appendAudit, db, newId } from "../db/store";
import type {
  AiTask,
  AiTaskStep,
  ApprovalDecision,
  BookingLeg,
  Receipt,
  Trip,
  User,
} from "../db/schema";
import {
  PATTERNS,
  type EffectSpec,
  type OperationSpec,
  type PatternId,
  type PatternSpec,
  type StepSpec,
} from "./spec";

export interface StartOptions {
  initiatorId?: string;
  prompt?: string;
  /** Stable trip id for tests. */
  tripId?: string;
  /** Seed receipts for pattern 06? Default true. */
  seedReceipts?: boolean;
}

export interface StartResult {
  task: AiTask;
  trip: Trip;
}

export function startPattern(patternId: PatternId, opts: StartOptions = {}): StartResult {
  const spec = PATTERNS[patternId];
  if (!spec) throw new Error(`unknown pattern: ${patternId}`);
  const initiator =
    (opts.initiatorId && db.state.users.find((u) => u.id === opts.initiatorId)) ||
    db.state.users.find((u) => u.id === "USR-sipho") ||
    db.state.users[0];
  if (!initiator) throw new Error("no users seeded");
  const prompt = opts.prompt ?? spec.triggerExample;

  // Build the draft trip from the spec's tripSeed.
  const tripId = opts.tripId ?? newId("TRIP");
  const bookings: BookingLeg[] = spec.tripSeed.bookings.map((b) => ({
    kind: b.kind,
    vendor: b.vendor,
    reference: b.reference,
    amountZar: b.amountZar,
    vatZar: b.vatZar,
    metadata: b.metadata ?? {},
  }));
  const totalZar = bookings.reduce((s, b) => s + b.amountZar, 0);

  // Find teammates if the pattern needs more than 1 traveller.
  const travellerIds = [initiator.id];
  if (spec.tripSeed.paxCount > 1) {
    const peers = db.state.users
      .filter((u) => u.department === initiator.department && u.id !== initiator.id)
      .slice(0, spec.tripSeed.paxCount - 1);
    travellerIds.push(...peers.map((u) => u.id));
  }

  // Pattern 04 special-case: the trip owner is Mandla, not the initiator.
  let ownerId = initiator.id;
  if (patternId === "04") {
    ownerId = "USR-mandla";
    travellerIds[0] = ownerId;
  }

  const trip: Trip = {
    id: tripId,
    orgId: initiator.orgId,
    pattern: patternId,
    ownerId,
    travellerIds,
    destination: spec.tripSeed.destination,
    startDate: new Date(Date.now() + 7 * 86400000).toISOString(),
    endDate: new Date(Date.now() + 10 * 86400000).toISOString(),
    costCentreId: initiator.costCentreId,
    status: spec.tripSeed.initialStatus,
    totalZar,
    bookings,
    approvals: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.state.trips.push(trip);

  // Seed receipts for Pattern 06 so the expense flow has data to work on.
  if (patternId === "06" && (opts.seedReceipts ?? true)) {
    seedJoburgReceipts(trip.id);
  }

  // Build the AiTask with steps materialised from the spec.
  const taskId = newId("TASK");
  const steps: AiTaskStep[] = spec.steps.map((s, i) => ({
    idx: i,
    title: s.title,
    agent: s.agent,
    state: i === 0 ? s.initialState : "pending",
    aiSay: i === 0 ? s.aiSay : "",
    thought: "",
    toolCalls: [],
    output: undefined,
  }));
  const task: AiTask = {
    id: taskId,
    orgId: initiator.orgId,
    pattern: patternId,
    initiatorId: initiator.id,
    userPrompt: prompt,
    status: spec.steps[0].initialState === "needs-input" ? "needs-input" : "running",
    currentStep: 0,
    totalSteps: spec.steps.length,
    steps,
    tripId: trip.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.state.aiTasks.push(task);

  appendAudit({
    orgId: trip.orgId,
    actorId: initiator.id,
    actorKind: "human",
    action: `pattern:start:${patternId}`,
    subjectKind: "task",
    subjectId: task.id,
    payload: { prompt, tripId: trip.id, totalSteps: steps.length },
  });
  appendAudit({
    orgId: trip.orgId,
    actorId: spec.steps[0].agent,
    actorKind: "ai",
    action: `step:start:${spec.steps[0].key}`,
    subjectKind: "task",
    subjectId: task.id,
    payload: { stepIdx: 0 },
  });

  return { task, trip };
}

/* ============================================================ */
/* applyOperation                                                */
/* ============================================================ */

export interface ApplyOptions {
  /** Acting user id (for audit attribution). Defaults to task initiator. */
  actorId?: string;
  /** Optional manager note (for approval decisions). */
  note?: string;
}

export interface ApplyResult {
  task: AiTask;
  trip?: Trip;
  appliedOperation: { stepKey: string; opKey: string };
}

export function applyOperation(
  taskId: string,
  stepKey: string,
  opKey: string,
  opts: ApplyOptions = {},
): ApplyResult {
  const task = db.state.aiTasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`task not found: ${taskId}`);
  const spec = PATTERNS[task.pattern];
  if (!spec) throw new Error(`pattern not found: ${task.pattern}`);

  // Verify the operation is allowed at the current step (no skipping ahead).
  const currentStep = task.steps[task.currentStep];
  if (!currentStep) throw new Error("task has no current step");
  const stepSpec = spec.steps[task.currentStep];
  if (stepSpec.key !== stepKey) {
    throw new Error(`step mismatch: expected ${stepSpec.key}, got ${stepKey}`);
  }
  const op = stepSpec.operations.find((o) => o.key === opKey);
  if (!op) {
    throw new Error(`unknown operation ${opKey} on step ${stepKey}`);
  }

  const trip = task.tripId ? db.state.trips.find((t) => t.id === task.tripId) : undefined;
  const actorId = opts.actorId ?? task.initiatorId;

  // Mark the current step done now (effects may advance further).
  currentStep.state = "done";
  currentStep.output = { applied: opKey, at: new Date().toISOString() };
  task.updatedAt = new Date().toISOString();

  // Run effects in order.
  for (const effect of op.effects) {
    runEffect(effect, { task, trip, op, stepSpec, actorId, note: opts.note });
  }

  return { task, trip, appliedOperation: { stepKey, opKey } };
}

function runEffect(
  effect: EffectSpec,
  ctx: { task: AiTask; trip?: Trip; op: OperationSpec; stepSpec: StepSpec; actorId: string; note?: string },
) {
  switch (effect.kind) {
    case "advance-step": {
      const next = ctx.task.currentStep + 1;
      const spec = PATTERNS[ctx.task.pattern];
      if (next < spec.steps.length) {
        ctx.task.currentStep = next;
        const nextSpec = spec.steps[next];
        const nextStep = ctx.task.steps[next];
        nextStep.state = nextSpec.initialState;
        nextStep.aiSay = nextSpec.aiSay;
        nextStep.title = nextSpec.title;
        nextStep.agent = nextSpec.agent;
        appendAudit({
          orgId: ctx.task.orgId,
          actorId: nextSpec.agent,
          actorKind: "ai",
          action: `step:start:${nextSpec.key}`,
          subjectKind: "task",
          subjectId: ctx.task.id,
          payload: { stepIdx: next },
        });
        // Reflect step.initialState onto the task status when appropriate.
        if (nextSpec.initialState === "needs-input" && ctx.task.status === "running") {
          ctx.task.status = "needs-input";
        } else if (nextSpec.initialState === "running" && ctx.task.status === "needs-input") {
          ctx.task.status = "running";
        }
      } else {
        // No more steps; let set-task-status effect (if any) be the source of truth.
        ctx.task.currentStep = spec.steps.length;
      }
      ctx.task.updatedAt = new Date().toISOString();
      return;
    }

    case "set-task-status":
      ctx.task.status = effect.status;
      ctx.task.updatedAt = new Date().toISOString();
      return;

    case "set-trip-status":
      if (!ctx.trip) return;
      ctx.trip.status = effect.status;
      ctx.trip.updatedAt = new Date().toISOString();
      appendAudit({
        orgId: ctx.trip.orgId,
        actorId: ctx.actorId,
        actorKind: "human",
        action: `trip:status:${effect.status}`,
        subjectKind: "trip",
        subjectId: ctx.trip.id,
        payload: { from: ctx.trip.status },
      });
      return;

    case "append-approval": {
      if (!ctx.trip) return;
      const approverId = resolveApprover(ctx.trip, effect.approverHint, ctx.actorId);
      const decision: ApprovalDecision = {
        stepId: `step-${ctx.stepSpec.key}`,
        approverId,
        decision: effect.decision,
        note: ctx.note,
        decidedAt: new Date().toISOString(),
      };
      ctx.trip.approvals.push(decision);
      appendAudit({
        orgId: ctx.trip.orgId,
        actorId: approverId,
        actorKind: effect.decision === "auto" ? "ai" : "human",
        action: `approval:${effect.decision}:${effect.approverHint}`,
        subjectKind: "trip",
        subjectId: ctx.trip.id,
        payload: { stepKey: ctx.stepSpec.key, note: ctx.note },
      });
      return;
    }

    case "audit":
      appendAudit({
        orgId: ctx.task.orgId,
        actorId: ctx.actorId,
        actorKind: "human",
        action: effect.action,
        subjectKind: "task",
        subjectId: ctx.task.id,
        payload: { stepKey: ctx.stepSpec.key, opKey: ctx.op.key },
      });
      return;

    case "resolve-receipt": {
      if (!ctx.trip) return;
      const receipt = db.state.receipts.find(
        (r: Receipt) => r.tripId === ctx.trip!.id && r.vendor.includes(effect.vendor),
      );
      if (!receipt) return;
      receipt.status = "matched";
      if (effect.resolution === "business" && receipt.vatZar > 0) {
        db.state.vatInvoices.push({
          id: newId("VAT"),
          tripId: ctx.trip.id,
          receiptId: receipt.id,
          amountZar: receipt.amountZar,
          vatZar: receipt.vatZar,
          sarsValid: receipt.vatZar >= 10 && receipt.amountZar >= 50,
          batchId: "Q3-2026",
        });
      }
      appendAudit({
        orgId: ctx.trip.orgId,
        actorId: ctx.actorId,
        actorKind: "human",
        action: `receipt:resolve:${effect.resolution}`,
        subjectKind: "receipt",
        subjectId: receipt.id,
        payload: { vendor: receipt.vendor, amountZar: receipt.amountZar },
      });
      return;
    }
  }
}

function resolveApprover(
  trip: Trip,
  hint: "self" | "manager" | "dept-head" | "cfo" | "ai",
  fallback: string,
): string {
  if (hint === "ai") return "Approval-01";
  if (hint === "self") return trip.ownerId;
  const owner = db.state.users.find((u) => u.id === trip.ownerId);
  if (!owner) return fallback;
  if (hint === "manager" && owner.managerId) return owner.managerId;
  if (hint === "dept-head") {
    const head = db.state.users.find((u) => u.department === owner.department && u.tier >= 4);
    if (head) return head.id;
  }
  if (hint === "cfo") return "USR-mandla";
  return fallback;
}

/* ============================================================ */
/* Pattern-06 helper                                              */
/* ============================================================ */

function seedJoburgReceipts(tripId: string) {
  const rows: Array<Omit<Receipt, "id" | "tripId">> = [
    { vendor: "FlySafair · FA213", amountZar: 1480, vatZar: 192, date: "2026-05-10", category: "flight", status: "matched" },
    { vendor: "Uber · airport → office", amountZar: 412, vatZar: 53, date: "2026-05-10", category: "ground", status: "auto" },
    { vendor: "Radisson Sandton", amountZar: 2900, vatZar: 378, date: "2026-05-10", category: "hotel", status: "matched" },
    { vendor: "Test Kitchen · dinner", amountZar: 1290, vatZar: 167, date: "2026-05-10", category: "meals", status: "auto" },
    { vendor: "Uber · hotel → meeting", amountZar: 84, vatZar: 11, date: "2026-05-11", category: "ground", status: "matched" },
    { vendor: "Truth Coffee", amountZar: 76, vatZar: 10, date: "2026-05-11", category: "meals", status: "flag" },
    { vendor: "Hotel breakfast (extra)", amountZar: 320, vatZar: 41, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Uber · office → airport", amountZar: 84, vatZar: 11, date: "2026-05-11", category: "ground", status: "matched" },
    { vendor: "Sandton City lunch", amountZar: 712, vatZar: 92, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Airport coffee", amountZar: 54, vatZar: 7, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Spar groceries (snacks)", amountZar: 198, vatZar: 26, date: "2026-05-11", category: "meals", status: "matched" },
    { vendor: "Cab tip", amountZar: 60, vatZar: 0, date: "2026-05-10", category: "ground", status: "matched" },
    { vendor: "Vodacom data top-up", amountZar: 60, vatZar: 8, date: "2026-05-10", category: "other", status: "matched" },
  ];
  for (const r of rows) {
    const id = newId("RCPT");
    db.state.receipts.push({ ...r, id, tripId });
    if (r.vatZar > 0 && r.status !== "flag") {
      db.state.vatInvoices.push({
        id: newId("VAT"),
        tripId,
        receiptId: id,
        amountZar: r.amountZar,
        vatZar: r.vatZar,
        sarsValid: r.vatZar >= 10 && r.amountZar >= 50,
        batchId: "Q3-2026",
      });
    }
  }
}

export { PATTERNS };
