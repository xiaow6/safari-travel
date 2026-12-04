import { type Page } from "@playwright/test";
import { approvalSheet, humanPane } from "../fixtures";
import { approvalsRow, expect, startTile, tripIdFromUrl } from "./auth-fixtures";

/**
 * The employee books the guided Cape Town trip (the manager approves in their
 * own browser), finishes it and starts reconciliation. The claim's receipts
 * are screened by the expense rules in force at that moment. Returns the
 * claim (expense trip) id.
 */
export async function guidedClaimForReview(employee: Page, manager: Page): Promise<string> {
  const bookingId = await startTile(employee, "Start guided demo");
  await (await approvalsRow(manager, "Cape Town", bookingId)).click();
  await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(manager.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
  await employee.reload();
  await humanPane(employee).getByRole("button", { name: "Finish booking" }).click();
  await humanPane(employee).getByRole("button", { name: "Reconcile expenses" }).click();
  await expect(employee).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
  return tripIdFromUrl(employee);
}
