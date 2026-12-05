/**
 * Approvers away (out of office) and their stand-ins.
 *
 * A person sets a period (South African calendar days, both inclusive) and a
 * stand-in from their own organisation; an administrator can set it for
 * them. While the period is active:
 * - new approval routes name the stand-in instead (applyStandIn, called by
 *   the route resolution in lib/pipeline/approval.ts before its conflict
 *   rule, so a stand-in who is the owner or a traveller is replaced by that
 *   rule as any conflicted approver would be);
 * - pending approval gates held by the absent person move to the stand-in
 *   (moveGatesToStandIns), each audited and e-mailed to the stand-in.
 * The step keeps who the settings named and why it moved (step.delegation,
 * beside step.conflict). When the period ends, new routes name the original
 * approver again; decisions already made stand, and gates already moved stay
 * with the stand-in (an administrator can reassign them).
 *
 * The calendar follows on-behalf grants: the demonstration business date in
 * demo mode, the real clock otherwise.
 */
import { appendAudit, db, newId } from "../db/store";
import type { Trip, TripApprovalWorkflow, User } from "../db/schema";
import { getDemoNow, getRuntimeMode } from "../server/config";
import { queueGateEmail } from "./outbox";
import type { ApproverAbsence, StepDelegation } from "./types";

export const MAX_ABSENCE_DAYS = 366;
export const MAX_LEAD_DAYS = 365;
const MAX_CHAIN = 5;
const SAST_OFFSET_MS = 2 * 3_600_000;
const DAY_MS = 86_400_000;

export const absenceNow = () => (getRuntimeMode().mode === "demo" ? getDemoNow() : new Date());
const sastDate = (at: Date) => new Date(at.getTime() + SAST_OFFSET_MS).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const validDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
/** The instant a period stops: midnight after its last day, South African time. */
export const absenceUntil = (absence: ApproverAbsence) => new Date(Date.parse(`${addDays(absence.endDate, 1)}T00:00:00Z`) - SAST_OFFSET_MS).toISOString();

export class AbsenceError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly field?: string) {
    super(message);
    this.name = "AbsenceError";
  }
}

const orgOf = (orgId: string) => db.state.organizations.find((org) => org.id === orgId);
export const absencesOf = (orgId: string): ApproverAbsence[] => orgOf(orgId)?.approverAbsences ?? [];
const userIn = (orgId: string, id: string) => db.state.users.find((user) => user.id === id && user.orgId === orgId);
const fullName = (user: User | undefined, id: string) => (user ? `${user.firstName} ${user.lastName}` : id);

export function isActiveAbsence(absence: ApproverAbsence, at: Date): boolean {
  if (absence.endedAt && Date.parse(absence.endedAt) <= at.getTime()) return false;
  const day = sastDate(at);
  return absence.startDate <= day && day <= absence.endDate;
}

export function absenceState(absence: ApproverAbsence, at: Date): "scheduled" | "active" | "ended" | "cancelled" {
  if (absence.endedAt && Date.parse(absence.endedAt) <= at.getTime()) {
    return sastDate(new Date(absence.endedAt)) < absence.startDate ? "cancelled" : "ended";
  }
  const day = sastDate(at);
  if (day < absence.startDate) return "scheduled";
  return day <= absence.endDate ? "active" : "ended";
}

export const activeAbsenceOf = (orgId: string, userId: string, at: Date) =>
  absencesOf(orgId).find((absence) => absence.userId === userId && isActiveAbsence(absence, at));

/**
 * The person who decides for `userId` now: their stand-in, followed while
 * the stand-in is away too (at most five steps, no loops). Null when
 * `userId` is not away, or when the chain ends at nobody usable (a loop, a
 * deactivated stand-in): then the original approver keeps the decision.
 */
export function standInFor(orgId: string, userId: string, at: Date): { standIn: User; absence: ApproverAbsence; until: string } | null {
  const first = activeAbsenceOf(orgId, userId, at);
  if (!first) return null;
  const seen = new Set([userId]);
  let absence = first;
  for (let hop = 0; hop < MAX_CHAIN; hop += 1) {
    const candidate = userIn(orgId, absence.standInId);
    if (!candidate || candidate.deactivatedAt || seen.has(candidate.id)) return null;
    seen.add(candidate.id);
    const next = activeAbsenceOf(orgId, candidate.id, at);
    if (!next) return { standIn: candidate, absence: first, until: absenceUntil(first) };
    absence = next;
  }
  return null;
}

type Step = TripApprovalWorkflow["steps"][number] & { delegation?: StepDelegation };
type StepLike = { key: string; actorId: string; actorName?: string; delegation?: StepDelegation };

/**
 * For route resolution (lib/pipeline/approval.ts routeWithoutConflicts),
 * before its conflict loop: when the approver a step names is away, the
 * step goes to the stand-in and records why. A stand-in who already decides
 * another step of the route is not used (one person would decide twice);
 * the original approver then keeps the step. The conflict rule runs after
 * this on the stand-in. Returns whether the step changed.
 */
export function applyStandIn(trip: Trip, step: StepLike, steps: readonly StepLike[], at: Date = absenceNow()): boolean {
  const found = standInFor(trip.orgId, step.actorId, at);
  if (!found) return false;
  if (steps.some((other) => other !== step && other.actorId === found.standIn.id)) return false;
  step.delegation = {
    originalActorId: step.actorId, reason: "out-of-office", via: "stand-in",
    absenceId: found.absence.id, until: found.until, movedAt: new Date().toISOString(),
  };
  step.actorId = found.standIn.id;
  if ("actorName" in step) step.actorName = fullName(found.standIn, found.standIn.id);
  return true;
}

export interface GateMove { tripId: string; stage: string; round: number; fromApproverId: string; toApproverId: string; absenceId: string }
export interface GateSkip { tripId: string; stage: string; round: number; approverId: string; absenceId: string; reason: "stand-in-is-owner" | "stand-in-is-traveller" | "stand-in-decides-other-step" | "no-usable-stand-in" }

const APPROVAL_STAGES = new Set(["approve", "finance-approve"]);

function pendingGates(orgId: string | null): Array<{ trip: Trip; step: Step; round: number }> {
  const out: Array<{ trip: Trip; step: Step; round: number }> = [];
  for (const trip of db.state.trips) {
    if (orgId && trip.orgId !== orgId) continue;
    if (!trip.stage || !APPROVAL_STAGES.has(trip.stage) || trip.status === "cancelled") continue;
    const step = trip.approvalWorkflow?.steps.find((candidate) => candidate.key === trip.stage) as Step | undefined;
    if (step) out.push({ trip, step, round: trip.approvalWorkflow?.round ?? 1 });
  }
  return out;
}

const SKIP_ACTION = "approval:delegation:skipped";
const MOVE_ACTION = "approval:delegation:moved";

function alreadySkipped(trip: Trip, stage: string, round: number, approverId: string, absenceId: string): boolean {
  return db.state.auditLog.some((entry) => {
    if (entry.action !== SKIP_ACTION || entry.subjectId !== trip.id) return false;
    const payload = (entry.payload ?? {}) as Record<string, unknown>;
    return payload.stage === stage && payload.round === round && payload.approverId === approverId && payload.absenceId === absenceId;
  });
}

/** What moveGatesToStandIns would do; read-only, for a cheap check before opening a transaction. */
export function standInMovesDue(orgId: string | null, at: Date = absenceNow()): { moves: GateMove[]; skips: GateSkip[] } {
  const moves: GateMove[] = [];
  const skips: GateSkip[] = [];
  for (const { trip, step, round } of pendingGates(orgId)) {
    const absence = activeAbsenceOf(trip.orgId, step.actorId, at);
    if (!absence) continue;
    const found = standInFor(trip.orgId, step.actorId, at);
    const base = { tripId: trip.id, stage: step.key, round, approverId: step.actorId, absenceId: absence.id };
    let reason: GateSkip["reason"] | null = null;
    if (!found) reason = "no-usable-stand-in";
    else if (found.standIn.id === trip.ownerId) reason = "stand-in-is-owner";
    else if (trip.travellerIds.includes(found.standIn.id)) reason = "stand-in-is-traveller";
    else if (trip.approvalWorkflow!.steps.some((other) => other !== step && other.actorId === found.standIn.id)) reason = "stand-in-decides-other-step";
    if (reason) {
      if (!alreadySkipped(trip, step.key, round, step.actorId, absence.id)) skips.push({ ...base, reason });
      continue;
    }
    moves.push({ tripId: trip.id, stage: step.key, round, fromApproverId: step.actorId, toApproverId: found!.standIn.id, absenceId: absence.id });
  }
  return { moves, skips };
}

const SKIP_TEXT: Record<GateSkip["reason"], string> = {
  "stand-in-is-owner": "the stand-in owns this trip",
  "stand-in-is-traveller": "the stand-in travels on this trip",
  "stand-in-decides-other-step": "the stand-in already decides another step of this approval",
  "no-usable-stand-in": "no usable stand-in (deactivated, or stand-ins hand back to each other)",
};

/**
 * Moves every pending gate held by someone who is away to their stand-in.
 * A gate whose stand-in may not decide it (owner, traveller, already decides
 * the other step) stays with the original approver, and that is audited
 * once; an administrator can reassign it. Must run inside db.tx. Safe to
 * call often: a moved gate no longer belongs to the absent person.
 */
export function moveGatesToStandIns(orgId: string | null, at: Date = absenceNow()): { moved: GateMove[]; skipped: GateSkip[] } {
  const { moves, skips } = standInMovesDue(orgId, at);
  const now = new Date();
  for (const move of moves) {
    const trip = db.state.trips.find((candidate) => candidate.id === move.tripId)!;
    const step = trip.approvalWorkflow!.steps.find((candidate) => candidate.key === move.stage) as Step;
    const absence = absencesOf(trip.orgId).find((candidate) => candidate.id === move.absenceId)!;
    const absent = userIn(trip.orgId, move.fromApproverId);
    const standIn = userIn(trip.orgId, move.toApproverId)!;
    step.delegation = {
      originalActorId: step.delegation?.originalActorId ?? move.fromApproverId, reason: "out-of-office", via: "stand-in",
      absenceId: absence.id, until: absenceUntil(absence), movedAt: now.toISOString(),
    };
    step.actorId = standIn.id;
    step.actorName = fullName(standIn, standIn.id);
    trip.updatedAt = now.toISOString();
    const entry = appendAudit({
      orgId: trip.orgId, actorId: "SYSTEM", actorKind: "system", action: MOVE_ACTION, subjectKind: "trip", subjectId: trip.id,
      payload: { stage: move.stage, round: move.round, fromApproverId: move.fromApproverId, toApproverId: standIn.id, absenceId: absence.id, until: absence.endDate, reason: "out-of-office" },
    });
    queueGateEmail({
      trip, entry, recipientId: standIn.id, stage: step.key as "approve" | "finance-approve", roleLabel: step.roleLabel, round: move.round, at: now,
      subjectPrefix: `On behalf of ${fullName(absent, move.fromApproverId)}: `,
      line: `${fullName(absent, move.fromApproverId)} is away until ${absence.endDate} and named you as stand-in, so this approval is now yours to decide.`,
    });
  }
  for (const skip of skips) {
    const trip = db.state.trips.find((candidate) => candidate.id === skip.tripId)!;
    appendAudit({
      orgId: trip.orgId, actorId: "SYSTEM", actorKind: "system", action: SKIP_ACTION, subjectKind: "trip", subjectId: trip.id,
      payload: { ...skip, message: `Not moved to the stand-in: ${SKIP_TEXT[skip.reason]}. It stays with the original approver; an administrator can reassign it.` },
    });
  }
  return { moved: moves, skipped: skips };
}

/* ------------------------------------------------------------------ */
/* Periods                                                             */
/* ------------------------------------------------------------------ */

export function absenceView(absence: ApproverAbsence, at: Date = absenceNow()) {
  const orgId = db.state.users.find((user) => user.id === absence.userId)?.orgId ?? "";
  return {
    id: absence.id,
    userId: absence.userId,
    userName: fullName(userIn(orgId, absence.userId), absence.userId),
    standInId: absence.standInId,
    standInName: fullName(userIn(orgId, absence.standInId), absence.standInId),
    startDate: absence.startDate,
    endDate: absence.endDate,
    until: absenceUntil(absence),
    note: absence.note ?? null,
    state: absenceState(absence, at),
    createdBy: absence.createdBy,
    createdAt: absence.createdAt,
    endedAt: absence.endedAt ?? null,
    endedBy: absence.endedBy ?? null,
  };
}

const overlaps = (a: { startDate: string; endDate: string }, b: { startDate: string; endDate: string }) => a.startDate <= b.endDate && b.startDate <= a.endDate;
/** Not ended, cancelled or past at `at`. */
const live = (absence: ApproverAbsence, at: Date) => ["scheduled", "active"].includes(absenceState(absence, at));

const INPUT_KEYS = ["userId", "standInId", "startDate", "endDate", "note"];

/**
 * Creates a period away. `actor` may set their own; an administrator may set
 * anyone's in their organisation. Moves pending gates at once when it starts
 * today. Must run inside db.tx.
 */
export function createAbsence(actor: User, input: Record<string, unknown>, isAdmin: boolean, at: Date = absenceNow()) {
  const extra = Object.keys(input).find((key) => !INPUT_KEYS.includes(key));
  if (extra) throw new AbsenceError(`Unknown field: ${extra}.`, 400, "invalid", extra);
  const userId = input.userId === undefined ? actor.id : input.userId;
  if (typeof userId !== "string") throw new AbsenceError("userId must be a user id.", 400, "invalid", "userId");
  if (userId !== actor.id && !isAdmin) throw new AbsenceError("Only an administrator can set a period away for someone else.", 403, "forbidden", "userId");
  const user = userIn(actor.orgId, userId);
  if (!user) throw new AbsenceError("user not found", 404, "not_found", "userId");
  if (user.deactivatedAt) throw new AbsenceError("This person is deactivated.", 409, "user_deactivated", "userId");
  if (typeof input.standInId !== "string") throw new AbsenceError("standInId (a person of your organisation) is required.", 400, "invalid", "standInId");
  if (input.standInId === user.id) throw new AbsenceError("The stand-in must be someone else.", 400, "invalid", "standInId");
  const standIn = userIn(actor.orgId, input.standInId);
  if (!standIn) throw new AbsenceError("The stand-in is not a person of this organisation.", 400, "invalid", "standInId");
  if (standIn.deactivatedAt) throw new AbsenceError("The stand-in is deactivated.", 400, "invalid", "standInId");
  if (!validDate(input.startDate)) throw new AbsenceError("startDate must be a date as YYYY-MM-DD.", 400, "invalid", "startDate");
  if (!validDate(input.endDate)) throw new AbsenceError("endDate must be a date as YYYY-MM-DD.", 400, "invalid", "endDate");
  const today = sastDate(at);
  const period = { startDate: input.startDate, endDate: input.endDate };
  if (period.endDate < period.startDate) throw new AbsenceError("endDate must not be before startDate.", 400, "invalid", "endDate");
  if (period.endDate < today) throw new AbsenceError(`The period has already ended (today is ${today}).`, 400, "invalid", "endDate");
  if (period.startDate > addDays(today, MAX_LEAD_DAYS)) throw new AbsenceError(`startDate may be at most ${MAX_LEAD_DAYS} days ahead.`, 400, "invalid", "startDate");
  const span = (Date.parse(`${period.endDate}T00:00:00Z`) - Date.parse(`${period.startDate}T00:00:00Z`)) / DAY_MS + 1;
  if (span > MAX_ABSENCE_DAYS) throw new AbsenceError(`A period may be at most ${MAX_ABSENCE_DAYS} days.`, 400, "invalid", "endDate");
  if (input.note !== undefined && (typeof input.note !== "string" || !input.note.trim() || input.note.length > 200)) {
    throw new AbsenceError("note must be 1–200 characters.", 400, "invalid", "note");
  }
  const all = absencesOf(actor.orgId);
  const clash = all.find((other) => other.userId === user.id && live(other, at) && overlaps(other, period));
  if (clash) throw new AbsenceError(`${fullName(user, user.id)} is already away from ${clash.startDate} to ${clash.endDate}.`, 409, "absence_overlap", "startDate");
  const backAndForth = all.find((other) => other.userId === standIn.id && other.standInId === user.id && live(other, at) && overlaps(other, period));
  if (backAndForth) throw new AbsenceError(`${fullName(standIn, standIn.id)} is away then and named ${fullName(user, user.id)} as stand-in.`, 409, "stand_in_loop", "standInId");

  const org = orgOf(actor.orgId)!;
  const absence: ApproverAbsence = {
    id: newId("OOO"), userId: user.id, standInId: standIn.id, startDate: period.startDate, endDate: period.endDate,
    ...(typeof input.note === "string" ? { note: input.note.trim() } : {}),
    createdBy: actor.id, createdAt: new Date().toISOString(),
  };
  (org.approverAbsences ??= []).push(absence);
  appendAudit({
    orgId: org.id, actorId: actor.id, actorKind: "human", action: "approval:absence:create", subjectKind: "user", subjectId: user.id,
    payload: { absenceId: absence.id, userId: user.id, standInId: standIn.id, startDate: absence.startDate, endDate: absence.endDate, byAdmin: actor.id !== user.id },
  });
  const result = isActiveAbsence(absence, at) ? moveGatesToStandIns(org.id, at) : { moved: [], skipped: [] };
  return { absence, ...result };
}

/**
 * Ends a period now (or cancels one that has not started). The person
 * themself or an administrator. Gates already moved stay with the stand-in.
 * Must run inside db.tx.
 */
export function endAbsence(actor: User, id: string, isAdmin: boolean, at: Date = absenceNow()): ApproverAbsence {
  const absence = absencesOf(actor.orgId).find((candidate) => candidate.id === id);
  if (!absence || (!isAdmin && absence.userId !== actor.id && absence.standInId !== actor.id)) throw new AbsenceError("period not found", 404, "not_found");
  if (!isAdmin && absence.userId !== actor.id) throw new AbsenceError("Only the person away or an administrator can end this period.", 403, "forbidden");
  if (!live(absence, at)) throw new AbsenceError("This period has already ended.", 409, "absence_ended");
  absence.endedAt = at.toISOString();
  absence.endedBy = actor.id;
  appendAudit({
    orgId: actor.orgId, actorId: actor.id, actorKind: "human", action: "approval:absence:end", subjectKind: "user", subjectId: absence.userId,
    payload: { absenceId: absence.id, state: absenceState(absence, at), endedAt: absence.endedAt },
  });
  return absence;
}

/**
 * Audit each step that route resolution gave to a stand-in. Called next to
 * auditConflicts in lib/pipeline/approval.ts, inside the same transaction.
 */
export function auditDelegations(trip: Trip, actorId: string): void {
  for (const step of (trip.approvalWorkflow?.steps ?? []) as Step[]) {
    const delegation = step.delegation;
    if (!delegation) continue;
    const already = db.state.auditLog.some((entry) => entry.subjectId === trip.id && (entry.action === "approval:delegation:routed" || entry.action === MOVE_ACTION)
      && (entry.payload as Record<string, unknown>)?.stage === step.key && (entry.payload as Record<string, unknown>)?.round === (trip.approvalWorkflow?.round ?? 1)
      && (entry.payload as Record<string, unknown>)?.toApproverId === step.actorId);
    if (already) continue;
    appendAudit({
      orgId: trip.orgId, actorId, actorKind: "system", action: "approval:delegation:routed", subjectKind: "trip", subjectId: trip.id,
      payload: {
        stage: step.key, round: trip.approvalWorkflow?.round ?? 1, fromApproverId: delegation.originalActorId, toApproverId: step.actorId,
        absenceId: delegation.absenceId, until: delegation.until, reason: "out-of-office",
      },
    });
  }
}
