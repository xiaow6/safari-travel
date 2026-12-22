/**
 * Who may act in the expense queue, built from lib/auth/access.ts. Finance
 * (or an administrator) decides, never on their own claim; the claim's owner
 * (or their delegate) answers requests for more information.
 */
import type { Receipt, Trip, User } from "../db/schema";
import { canOperateTrip, canViewReceipt, holdsGrantFrom } from "../auth/access";
import { db } from "../db/store";
import { claimSubmitted } from "./queue";

const reviewer = (user: User) => user.role === "finance" || user.role === "admin";

export const canDecideClaim = (user: User, trip: Trip) => reviewer(user) && user.id !== trip.ownerId;

/** For a non-reviewer, canOperateTrip means owner or on-behalf delegate. */
export const canRespondToClaim = (user: User, trip: Trip) =>
  user.id === trip.ownerId || (!reviewer(user) && canOperateTrip(user, trip));

/**
 * Add, edit or remove receipts on a claim: its owner or delegate, or finance
 * or an administrator of the same organisation (canOperateTrip on an expense
 * claim). Finance and administrators who do not act for the owner only
 * once the claim is submitted (D4). Whether it is still open is checked separately.
 */
export const canEnterReceipts = (user: User, trip: Trip) => trip.pipeline === "expense" && canOperateTrip(user, trip) &&
  (claimSubmitted(trip) || trip.ownerId === user.id || holdsGrantFrom(user, trip.ownerId));

/**
 * D4: until the employee submits the claim, its receipts are theirs alone
 * (owner or delegate). Finance and administrators see them, their documents
 * and their VAT lines only after submission. Builds on canViewReceipt.
 */
export function canSeeReceipt(user: User, receipt: Receipt): boolean {
  if (!canViewReceipt(user, receipt)) return false;
  const trip = db.state.trips.find((candidate) => candidate.id === receipt.tripId);
  if (!trip) return false;
  return claimSubmitted(trip) || trip.ownerId === user.id || holdsGrantFrom(user, trip.ownerId);
}
