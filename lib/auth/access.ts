/**
 * Request identity and read/write scoping for business routes.
 *
 * demo mode: unchanged presentation behaviour, the client-supplied actorId
 * is passed through and nothing is filtered.
 * required mode: a valid session is mandatory (401), the actor always comes
 * from the session, and every record is first limited to the actor's
 * organisation (others answer as missing), then filtered by role (403/404).
 * Who may decide an approval gate is still decided by the pipeline runner.
 */
import { db } from "../db/store";
import type { AuditLogEntry, Receipt, Trip, User } from "../db/schema";
import { currentApprovalActor } from "../pipeline/approval";
import { getAuthMode, getRuntimeMode } from "../server/config";
import { calendarNowMs } from "../pipeline/calendar";
import { sessionToken, userForToken } from "./session";

export type ActorContext =
  | { required: false; user?: undefined }
  | { required: true; user: User };

const jsonError = (error: string, status: number) => Response.json({ error }, { status });
export const unauthorized = () => jsonError("Sign in required.", 401);
export const forbidden = (message = "You do not have access to this resource.") => jsonError(message, 403);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Basic CSRF defence on top of SameSite=Lax: a state-changing request that
 * carries an Origin header must come from this host.
 */
export function crossSiteRejected(req: Request): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return false;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
  try {
    return new URL(origin).host !== host.split(",")[0].trim();
  } catch {
    return true;
  }
}

/** One entry point for every business route. Returns a Response to send back on failure. */
export function requireActor(req: Request): ActorContext | Response {
  if (getAuthMode() === "demo") return { required: false };
  if (crossSiteRejected(req)) return forbidden("Cross-site request rejected.");
  const user = userForToken(sessionToken(req));
  if (!user) return unauthorized();
  return { required: true, user };
}

/**
 * Model-path switches from the request body. In required mode they are
 * ignored: how a stage is produced is the server's choice, not the client's.
 */
export function pipelineFlags(ctx: ActorContext, body: { deterministic?: unknown; strict?: unknown } | null | undefined) {
  if (ctx.required) return { deterministic: undefined, strict: undefined };
  return {
    deterministic: typeof body?.deterministic === "boolean" ? body.deterministic : undefined,
    strict: typeof body?.strict === "boolean" ? body.strict : undefined,
  };
}

/** Actor id to hand to the runner: the session user, or the demo role from the body. */
export function actorIdFor(ctx: ActorContext, bodyActorId?: unknown): string | undefined {
  if (ctx.required) return ctx.user.id;
  return typeof bodyActorId === "string" ? bodyActorId : undefined;
}

const isAdmin = (user: User) => user.role === "admin";
const isFinance = (user: User) => user.role === "finance";

/* ------------------------------------------------------------------ */
/* Organisation layer. Every predicate below starts here: a record of   */
/* another organisation is invisible, whatever the role. Routes never   */
/* compare orgId themselves; they only call these functions.            */
/* ------------------------------------------------------------------ */

const inOrg = (user: User, orgId: string | undefined) => !!orgId && orgId === user.orgId;

/** A person of the actor's organisation (active or not), never another tenant's. */
export function orgUser(actor: User, userId: string | null | undefined): User | undefined {
  if (!userId) return undefined;
  return db.state.users.find((user) => user.id === userId && user.orgId === actor.orgId);
}

/** A trip of the actor's organisation; other tenants' trips do not exist here. */
export function orgTrip(actor: User, tripId: string): Trip | undefined {
  return db.state.trips.find((trip) => trip.id === tripId && trip.orgId === actor.orgId);
}

function tripOfReceipt(actor: User, receipt: Receipt): Trip | undefined {
  return orgTrip(actor, receipt.tripId);
}

/** Valid on-behalf grant from an active person of the same organisation. */
export function holdsGrantFrom(user: User, grantorId: string): boolean {
  const grantor = orgUser(user, grantorId);
  if (!grantor || grantor.deactivatedAt) return false;
  const now = calendarNowMs();
  return (user.onBehalfGrants ?? []).some((grant) =>
    grant.granteeId === user.id && grant.grantorId === grantorId &&
    Number.isFinite(Date.parse(grant.validUntil)) && Date.parse(grant.validUntil) > now);
}

/** Owner, or a delegate holding a valid on-behalf grant from the owner. */
function actsForOwner(user: User, trip: Trip): boolean {
  return trip.ownerId === user.id || holdsGrantFrom(user, trip.ownerId);
}

function isApproverOf(user: User, trip: Trip): boolean {
  if (trip.approvalWorkflow?.steps?.some((step) => step.actorId === user.id)) return true;
  if (trip.approvals.some((decision) => decision.approverId === user.id)) return true;
  // Historical booking records without a workflow route approval to the owner's
  // manager. An expense claim never has a workflow and is not the manager's to
  // read: its receipts are for the owner, finance and administrators.
  if (!trip.approvalWorkflow && trip.pipeline !== "expense" && orgUser(user, trip.ownerId)?.managerId === user.id) return true;
  return false;
}

/**
 * How much of a trip the actor may see:
 * - "full": admin, owner or delegate, approver, finance on expense work
 * - "traveller": listed traveller on a booking only — itinerary without money
 *   (tripViewFor); never on an expense claim
 * - "none": everything else, including every trip of another organisation
 */
export type TripAccess = "none" | "traveller" | "full";

/** D4: an expense claim reaches finance when its owner submits it (leaves match). Same rule as lib/expenses/queue.ts claimSubmitted. */
const submittedClaim = (trip: Trip) => trip.pipeline === "expense" && (trip.stage ?? "match") !== "match";

export function tripAccess(user: User, trip: Trip): TripAccess {
  if (!inOrg(user, trip.orgId)) return "none";
  if (isAdmin(user) || actsForOwner(user, trip) || isApproverOf(user, trip) ||
    (isFinance(user) && submittedClaim(trip))) return "full";
  // An expense claim is the owner's spending, not an itinerary: being listed
  // as a traveller on it (copied from the booking) gives no view at all.
  if (trip.pipeline === "expense") return "none";
  return trip.travellerIds.includes(user.id) ? "traveller" : "none";
}

export const canViewTrip = (user: User, trip: Trip) => tripAccess(user, trip) !== "none";

/**
 * Non-approval changes (submit plan, edit cart, clarify, book, pay, expense
 * steps): owner or delegate, finance on expense workflows, or an admin —
 * all within the actor's organisation.
 */
export function canOperateTrip(user: User, trip: Trip): boolean {
  if (!inOrg(user, trip.orgId)) return false;
  return isAdmin(user) || actsForOwner(user, trip) || (isFinance(user) && submittedClaim(trip));
}

const APPROVAL_STAGES = new Set(["approve", "finance-approve", "self-confirm"]);

/**
 * Advance check before the runner. At a recorded approval gate the runner
 * decides who may act; elsewhere the actor must be able to operate the trip.
 */
export function advanceDenied(user: User, trip: Trip): Response | null {
  if (!canViewTrip(user, trip)) return notFoundTrip();
  if (currentApprovalActor(trip)) return null;
  const stage = trip.stage ?? "plan";
  if (APPROVAL_STAGES.has(stage)) {
    // Historical record without a workflow: only the owner's manager approves.
    return orgUser(user, trip.ownerId)?.managerId === user.id ? null : forbidden("actor not allowed: only the traveller's manager can decide this approval.");
  }
  return canOperateTrip(user, trip) ? null : forbidden();
}

/** Hidden trips look absent, so IDs cannot be probed. */
export const notFoundTrip = () => jsonError("trip not found", 404);

export function visibleTrips(ctx: ActorContext): Trip[] {
  if (!ctx.required) return db.state.trips;
  return db.state.trips.filter((trip) => canViewTrip(ctx.user, trip));
}

/**
 * Receipts and their documents carry money and personal spending: only the
 * claim's owner (or their delegate), finance and admins of the same
 * organisation. A fellow traveller or an approver of the trip sees none.
 */
export function canViewReceipt(user: User, receipt: Receipt): boolean {
  const trip = tripOfReceipt(user, receipt);
  if (!trip) return false;
  if (actsForOwner(user, trip)) return true;
  // A draft claim's receipts are the owner's alone (D4).
  if (trip.pipeline === "expense" && !submittedClaim(trip)) return false;
  return isAdmin(user) || isFinance(user);
}

export function canResolveReceipt(user: User, receipt: Receipt): boolean {
  const trip = tripOfReceipt(user, receipt);
  if (!trip) return false;
  return isAdmin(user) || isFinance(user) || canOperateTrip(user, trip);
}

/** Audit trail spans every user: compliance roles only, and only their organisation's entries. */
export const canReadAudit = (user: User) => isAdmin(user) || isFinance(user);

export function visibleAuditEntries(user: User): AuditLogEntry[] {
  if (!canReadAudit(user)) return [];
  return db.state.auditLog.filter((entry) => inOrg(user, entry.orgId));
}

/**
 * Shared check for /api/trips/[id]/* routes. No-op in demo mode. In
 * required mode a missing trip, another organisation's trip and an invisible
 * trip all give the same 404. By default full access is required: a route
 * that has a money-free traveller view opts in with `traveller: true` and must
 * shape its answer with tripViewFor(). `operate` requires canOperateTrip (403).
 */
export function tripAccessDenied(ctx: ActorContext, tripId: string, opts: { operate?: boolean; traveller?: boolean } = {}): Response | null {
  if (!ctx.required) return null;
  const trip = orgTrip(ctx.user, tripId);
  if (!trip) return notFoundTrip();
  const access = tripAccess(ctx.user, trip);
  if (access === "none") return notFoundTrip();
  if (access === "traveller" && !opts.traveller) return forbidden("Travellers can open the itinerary only.");
  if (opts.operate && !canOperateTrip(ctx.user, trip)) return forbidden();
  return null;
}
