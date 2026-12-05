import { approvalSheet, humanPane } from "../fixtures";
import { DURBAN_PROMPT, expect, planTrip, test } from "./auth-fixtures";

/**
 * Re-quote. An expired quote needs the provider clock moved past the 24 h
 * quote validity; that clock (lib/providers/index.ts setProviderClock) is
 * test-only and the e2e servers expose no way to move it, so only the
 * current-quote state is covered here: no "Refresh prices" anywhere and the
 * approver's buttons enabled.
 */

test("with current quotes there is no 'Refresh prices', and the approver can decide", async ({ signInAs }) => {
  const owner = await signInAs("employee");
  const id = await planTrip(owner, DURBAN_PROMPT);
  // Typed requests carry real (simulated) quotes with an expiry.
  await expect(owner.getByText(/Quote valid until|h left until/).first()).toBeVisible();
  await expect(owner.getByRole("button", { name: "Refresh prices" })).toHaveCount(0);
  await expect(owner.getByTestId("requote-bar")).toHaveCount(0);
  await expect(owner.getByTestId("requote-result")).toHaveCount(0);

  const manager = await signInAs("manager");
  await manager.goto(`/#trip/${id}`);
  const sheet = approvalSheet(manager);
  await expect(sheet.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  await expect(sheet.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();
  await expect(manager.getByText("is asked on their trip page to refresh the prices", { exact: false })).toHaveCount(0);
  await expect(humanPane(manager).getByRole("button", { name: "Refresh prices" })).toHaveCount(0);
});
