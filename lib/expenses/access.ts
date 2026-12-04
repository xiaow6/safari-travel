/**
 * Who may act in the expense queue, built from lib/auth/access.ts. Finance
 * (or an administrator) decides, never on their own claim; the claim's owner
 * (or their delegate) answers requests for more information.
 */
import type { Trip, User } from "../db/schema";
import { canOperateTrip } from "../auth/access";

const reviewer = (user: User) => user.role === "finance" || user.role === "admin";

export const canDecideClaim = (user: User, trip: Trip) => reviewer(user) && user.id !== trip.ownerId;

/** For a non-reviewer, canOperateTrip means owner or on-behalf delegate. */
export const canRespondToClaim = (user: User, trip: Trip) =>
  user.id === trip.ownerId || (!reviewer(user) && canOperateTrip(user, trip));

/**
 * Add, edit or remove receipts on a claim: its owner or delegate, or finance
 * or an administrator of the same organisation (canOperateTrip on an expense
 * claim). Whether the claim is still open is checked separately.
 */
export const canEnterReceipts = (user: User, trip: Trip) => trip.pipeline === "expense" && canOperateTrip(user, trip);
