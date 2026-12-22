import { approvalSheet } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, getTrip, planTrip, test } from "./auth-fixtures";

/*
 * Round 10 (R4): the owner of a waiting request can withdraw it. The approver
 * cannot withdraw it for them, no longer has it to decide, and nothing was booked.
 */

test("the owner withdraws a waiting request; the approver no longer sees it to decide", async ({ signInAs }) => {
  const owner = await signInAs("employee");
  const id = await planTrip(owner, DURBAN_PROMPT);
  expect((await getTrip(owner, id)).stage).toBe("approve");

  // Before: it is in Lerato's queue, and the withdraw action is not hers.
  const approver = await signInAs("manager");
  const row = await approvalsRow(approver, "Durban", id);
  await expect(row).toBeVisible();
  await row.click();
  await expect(approvalSheet(approver).getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await expect(approver.getByRole("main").getByRole("button", { name: "Withdraw request" })).toHaveCount(0);

  // Lerato cannot withdraw it for him.
  const forged = await approver.request.post(`/api/trips/${id}/advance`, { data: { opKey: "withdraw", expectedStage: "approve" } });
  expect(forged.status()).toBe(403);

  // The owner withdraws it, with a reason for Lerato. The trip page offers no
  // working button for this yet (pinned in known-defects.spec.ts), so this one
  // step goes through the same request the page would send.
  const withdrawn = await owner.request.post(`/api/trips/${id}/advance`, {
    data: { opKey: "withdraw", expectedStage: "approve", note: "The client moved the meeting online." },
  });
  expect(withdrawn.status(), await withdrawn.text()).toBe(200);
  await expect.poll(async () => (await getTrip(owner, id)).stage, { timeout: 30_000 }).toBe("cancelled");
  const trip = await getTrip(owner, id) as unknown as { paymentRecord?: unknown; withdrawal?: { reason?: string } };
  expect(trip.paymentRecord).toBeUndefined();
  expect(trip.withdrawal?.reason).toBe("The client moved the meeting online.");
  await owner.reload();
  await expect(owner.getByRole("main").getByRole("heading", { name: "Your request · waiting for approval" })).toHaveCount(0);

  // After: gone from the approver's queue, and her open page offers no decision.
  await expect(approver.getByRole("button", { name: `Review Durban ${id}` })).toHaveCount(0);
  await approvalsRow(approver, "Durban", id);
  await expect(approver.getByRole("button", { name: `Review Durban ${id}` })).toHaveCount(0);
  await approver.goto(`/#trip/${id}`);
  await expect(approver.getByRole("main")).toContainText("Johannesburg → Durban");
  await expect(approver.getByRole("button", { name: /^Approve( as .+)?$/ })).toHaveCount(0);
});
