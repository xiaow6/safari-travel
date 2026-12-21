/**
 * Traveller-profile readiness before booking.
 *
 * Checked when a trip moves from SEARCH to BOOK (the owner's confirm-cart and
 * the automatic cascade alike), through lib/profile travellersReadyForBooking:
 * who is not ready and which fields they still owe, by name only.
 *
 *   setting on and real sign-in (SAFIRI_AUTH_MODE=required)
 *       the trip waits at SEARCH with trip.profileHold. Audit
 *       "trip:profiles:hold" (payload: travellerIds still missing something,
 *       recipients = owner + those travellers) so the outbox can tell them.
 *       The owner's next confirm-cart checks again; when every profile is
 *       complete the hold is removed ("trip:profiles:ready") and booking
 *       goes ahead. No background job re-checks.
 *   otherwise
 *       booking goes ahead; the gaps are kept as trip.profileWarning and
 *       audited once as "trip:profiles:incomplete".
 *
 * Nothing here reads or copies a protected value.
 */
import { appendAudit, db } from "../db/store";
import type { ProfileGapEntry, Trip } from "../db/schema";
import { travellersReadyForBooking } from "../profile";
import { getAuthMode } from "../server/config";
import { businessNowIso } from "./clock";

export const requireCompleteProfiles = (orgId: string): boolean =>
  db.state.organizations.find((org) => org.id === orgId)?.profileRequirement?.requireCompleteBeforeBooking === true;

/** Gaps by traveller: names and field names only. */
export function profileGapsFor(trip: Trip): ProfileGapEntry[] {
  return travellersReadyForBooking(trip).travellers
    .filter((traveller) => !traveller.ready)
    .map((traveller) => ({ travellerId: traveller.travellerId, name: traveller.name, missing: [...traveller.missing] }));
}

/**
 * Before SEARCH → BOOK. Returns "hold" when booking must wait (the trip is
 * left at SEARCH with profileHold set), else "proceed". Call inside db.tx.
 */
export function checkProfilesBeforeBooking(trip: Trip, actorId: string): "hold" | "proceed" {
  if ((trip.pipeline ?? "booking") !== "booking") return "proceed";
  const gaps = profileGapsFor(trip);
  const enforced = getAuthMode() === "required" && requireCompleteProfiles(trip.orgId);
  const now = businessNowIso();
  const audit = (action: string, payload: Record<string, unknown>) => appendAudit({
    orgId: trip.orgId, actorId, actorKind: actorId === "SYSTEM" ? "system" : "human", action,
    subjectKind: "trip", subjectId: trip.id, payload,
  });
  const summary = gaps.map((gap) => ({ travellerId: gap.travellerId, missing: gap.missing }));

  if (gaps.length === 0) {
    if (trip.profileHold) {
      audit("trip:profiles:ready", { waitedSince: trip.profileHold.since });
      delete trip.profileHold;
    }
    delete trip.profileWarning;
    return "proceed";
  }
  if (!enforced) {
    const changed = JSON.stringify(trip.profileWarning?.travellers ?? null) !== JSON.stringify(gaps);
    trip.profileWarning = { at: now, travellers: gaps };
    delete trip.profileHold;
    if (changed) audit("trip:profiles:incomplete", { enforced: false, travellers: summary });
    return "proceed";
  }
  const first = !trip.profileHold;
  const changed = first || JSON.stringify(trip.profileHold!.travellers) !== JSON.stringify(gaps);
  trip.profileHold = { since: trip.profileHold?.since ?? now, checkedAt: now, travellers: gaps };
  // A retry with the same gaps does not notify everyone again.
  if (changed) {
    audit("trip:profiles:hold", {
      first,
      travellers: summary,
      travellerIds: gaps.map((gap) => gap.travellerId),
      recipients: [...new Set([trip.ownerId, ...gaps.map((gap) => gap.travellerId)])],
    });
  }
  return "hold";
}
