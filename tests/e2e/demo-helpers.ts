import { type Page } from "@playwright/test";
import { approvalSheet, clickOp, expect, fetchTrip, humanPane, startDemo } from "./fixtures";

/**
 * A booked, finished guided trip with a fresh expense claim; returns the claim
 * id. With `submit`, the presenter also submits the claim ("Review flags"):
 * since round 9 (D4) finance sees a claim's receipts only after that.
 */
export async function guidedClaim(page: Page, { submit = false } = {}): Promise<string> {
  const bookingId = await startDemo(page, "Start guided demo");
  await approvalSheet(page).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
  await humanPane(page).getByRole("button", { name: "Mark as complete" }).click();
  await humanPane(page).getByRole("button", { name: "Reconcile expenses" }).click();
  await expect(page).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
  const claimId = decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
  if (submit) {
    await clickOp(page, "Review flags");
    await expect.poll(async () => (await fetchTrip(page, claimId)).stage).not.toBe("match");
  }
  return claimId;
}

