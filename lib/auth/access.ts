/**
 * Request identity and read/write scoping for business routes.
 *
 * demo mode: unchanged presentation behaviour, the client-supplied actorId
 * is passed through and nothing is filtered.
 * required mode: a valid session is mandatory (401), the actor always comes
 * from the session, and trips/receipts are filtered by the rules below (403).
 * Who may decide an approval gate is still decided by the pipeline runner.
 */
import { db } from "../db/store";
import type { Receipt, Trip, User } from "../db/schema";
import { currentApprovalActor } from "../pipeline/approval";
import { getAuthMode, getDemoNow, getRuntimeMode } from "../server/config";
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

/** Actor id to hand to the runner: the session user, or the demo role from the body. */
export function actorIdFor(ctx: ActorContext, bodyActorId?: unknown): string | undefined {
  if (ctx.required) return ctx.user.id;
  return typeof bodyActorId === "string" ? bodyActorId : undefined;
}

const isAdmin = (user: User) => user.role === "admin";
const isFinance = (user: User) => user.role === "finance";

export function holdsGrantFrom(user: User, grantorId: string): boolean {
  const now = getRuntimeMode().mode === "demo" ? getDemoNow().getTime() : Date.now();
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
  // Historical records without a workflow route approval to the owner's manager.
  if (!trip.approvalWorkflow) {
    const owner = db.state.users.find((candidate) => candidate.id === trip.ownerId);
    if (owner?.managerId === user.id) return true;
  }
  return false;
}

export function canViewTrip(user: User, trip: Trip): boolean {
  return isAdmin(user) || actsForOwner(user, trip) || trip.travellerIds.includes(user.id) ||
    isApproverOf(user, trip) || (isFinance(user) && trip.pipeline === "expense");
}

/**
 * Non-approval changes (submit plan, edit cart, clarify, book, pay, expense
 * steps): owner or delegate, finance on expense workflows, or an admin.
 */
export function canOperateTrip(user: User, trip: Trip): boolean {
  return isAdmin(user) || actsForOwner(user, trip) || (isFinance(user) && trip.pipeline === "expense");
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
    const owner = db.state.users.find((candidate) => candidate.id === trip.ownerId);
    return owner?.managerId === user.id ? null : forbidden("actor not allowed: only the traveller's manager can decide this approval.");
  }
  return canOperateTrip(user, trip) ? null : forbidden();
}

/** Hidden trips look absent, so IDs cannot be probed. */
export const notFoundTrip = () => jsonError("trip not found", 404);

export function visibleTrips(ctx: ActorContext): Trip[] {
  if (!ctx.required) return db.state.trips;
  return db.state.trips.filter((trip) => canViewTrip(ctx.user, trip));
}

export function canViewReceipt(user: User, receipt: Receipt): boolean {
  if (isAdmin(user) || isFinance(user)) return true;
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  return !!trip && canViewTrip(user, trip);
}

export function canResolveReceipt(user: User, receipt: Receipt): boolean {
  if (isAdmin(user) || isFinance(user)) return true;
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  return !!trip && canOperateTrip(user, trip);
}

/** Audit trail spans every user: compliance roles only. */
export const canReadAudit = (user: User) => isAdmin(user) || isFinance(user);

/**
 * Shared check for /api/trips/[id]/* routes. No-op in demo mode and for
 * unknown IDs (the route keeps its own not-found response). Invisible trips
 * answer 404 so IDs cannot be probed; view-only access to a change is 403.
 */
export function tripAccessDenied(ctx: ActorContext, tripId: string, opts: { operate?: boolean } = {}): Response | null {
  if (!ctx.required) return null;
  const trip = db.state.trips.find((candidate) => candidate.id === tripId);
  if (!trip) return null;
  if (!canViewTrip(ctx.user, trip)) return notFoundTrip();
  if (opts.operate && !canOperateTrip(ctx.user, trip)) return forbidden();
  return null;
}
