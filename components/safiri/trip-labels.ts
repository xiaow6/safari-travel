/**
 * Step names as the person reading them would say it (round 9, U4 / U14).
 * Wraps lib/travel/workflow-display's stageLabel / tripProgress, which stay the
 * shared defaults: a planned cart reads "Review and submit", and an expense
 * claim reads in the claimant's words unless the reader is finance.
 */
import type { Trip } from "@/lib/db/schema";
import { stageLabel as libStageLabel, tripProgress as libTripProgress } from "@/lib/travel/workflow-display";

const CLAIMANT_STEPS: Record<string, string> = {
  match: "Add receipts", resolve: "Answer questions", "vat-batch": "With finance", "post-gl": "With finance", done: "Paid out",
};

export function stepLabel(trip: Trip, { finance = false } = {}): string {
  if (trip.pipeline === "expense" && !finance) return CLAIMANT_STEPS[trip.stage ?? "match"] ?? libStageLabel(trip);
  if ((trip.stage ?? "plan") === "plan" && trip.pipeline !== "expense" && (trip.bookings?.length ?? 0) > 0) return "Review and submit";
  return libStageLabel(trip);
}

/** The progress bar. A claimant sees three steps; finance keeps its four. */
export function stepProgress(trip: Trip, { finance = false } = {}): Array<[string, string]> {
  if (trip.pipeline === "expense" && !finance) return [["match", "Add receipts"], ["resolve", "Answer questions"], ["vat-batch", "Submitted to finance"]];
  return libTripProgress(trip);
}
