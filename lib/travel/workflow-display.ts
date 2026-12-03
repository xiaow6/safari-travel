import type { Trip } from "../db/schema";

export const stageLabels: Record<string, string> = {
  plan: "Complete your brief", "self-confirm": "Confirm your trip", approve: "Manager approval",
  "finance-approve": "Finance approval", search: "Review itinerary", book: "Reservations",
  pay: "Payment", distribute: "Itinerary ready", done: "Completed", cancelled: "Cancelled",
  match: "Match receipts", resolve: "Review flagged receipts", "vat-batch": "Review VAT", "post-gl": "Post to ledger",
};

export function currentReviewer(trip: Trip) {
  return trip.approvalWorkflow?.steps?.find((step) => step.key === trip.stage);
}

export function stageLabel(trip: Trip): string {
  if (trip.stage === "approve" && trip.approvalWorkflow?.kind === "dual") return "Department approval";
  return stageLabels[trip.stage ?? "plan"] ?? trip.stage ?? "Trip brief";
}

export function workflowLabel(trip: Trip): string {
  if (trip.pipeline === "expense") return "Expense reconciliation";
  if (trip.approvalWorkflow?.kind === "self") return "Self-service travel";
  if (trip.approvalWorkflow?.kind === "dual") return "Two-step approval";
  return "Manager approval";
}

export function awaitingReviewer(trip: Trip): boolean {
  return trip.stage === "approve" || trip.stage === "finance-approve";
}

export function tripProgress(trip: Trip): Array<[string, string]> {
  if (trip.pipeline === "expense") return [["match", "Match receipts"], ["resolve", "Review exceptions"], ["vat-batch", "VAT summary"], ["post-gl", "Ledger"]];
  const review: Array<[string, string]> = trip.approvalWorkflow?.kind === "self"
    ? [["self-confirm", "Your confirmation"]]
    : trip.approvalWorkflow?.kind === "dual"
      ? [["approve", "Department"], ["finance-approve", "Finance"]]
      : [["approve", "Manager"]];
  return [["plan", "Trip brief"], ...review, ["search", "Travel options"], ["book", "Reservations"], ["pay", "Payment"], ["distribute", "Itinerary"]];
}
