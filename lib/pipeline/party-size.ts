import type { Trip } from "../db/schema";

/** Everyone the trip is priced for: named travellers plus seats still to be named (round 12 Z2). */
export function partySize(trip: Pick<Trip, "travellerIds" | "unnamedTravellers">): number {
  return trip.travellerIds.length + Math.max(0, trip.unnamedTravellers ?? 0);
}
