import { type Page } from "@playwright/test";
import { approvalSheet, expect, humanPane, startDemo } from "./fixtures";

/** A booked, finished guided trip with a fresh expense claim; returns the claim id. */
export async function guidedClaim(page: Page): Promise<string> {
  const bookingId = await startDemo(page, "Start guided demo");
  await approvalSheet(page).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
  await humanPane(page).getByRole("button", { name: "Mark as complete" }).click();
  await humanPane(page).getByRole("button", { name: "Reconcile expenses" }).click();
  await expect(page).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
  return decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
}

