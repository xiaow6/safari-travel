import { approvalSheet, currentStep, expectInFirstScreen, humanPane, planOverPolicyTrip } from "../fixtures";
import { approvalsRow, expect, fullName, getTrip, people, startTile, test } from "./auth-fixtures";

/**
 * Over-policy reason and the one-screen approval page with real sign-in:
 * the traveller and each approver in their own browser.
 */

const REASON = "Quarterly FSCA review needs the whole risk team on site.";

test("a held request says 'Needs a policy reason' in the owner's My Trips until the reason is given", async ({ signInAs }) => {
  const traveller = await signInAs("employee");
  const id = await planOverPolicyTrip(traveller);
  const pane = humanPane(traveller);
  await expect(pane.getByLabel("Reason for going outside travel policy")).toBeVisible();
  await traveller.getByRole("button", { name: "My Trips", exact: true }).click();
  const row = traveller.getByRole("button", { name: `Open Cape Town ${id}` });
  await expect(row).toContainText("Needs a policy reason");
  await row.click();
  await pane.getByLabel("Reason for going outside travel policy").fill(REASON);
  await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
  await expect(currentStep(traveller)).toContainText("Manager");
  await traveller.getByRole("button", { name: "My Trips", exact: true }).click();
  await expect(traveller.getByRole("button", { name: `Open Cape Town ${id}` })).not.toContainText("Needs a policy reason");
});

test("an over-policy request needs a proper reason, which the manager then sees on their own decision page", async ({ signInAs, allowResourceError }) => {
  const { employee } = people();
  allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 422);
  const traveller = await signInAs("employee");
  const id = await planOverPolicyTrip(traveller);
  expect((await getTrip(traveller, id)).stage).toBe("plan");

  // Nobody is asked to decide while the trip waits for a reason.
  const manager = await signInAs("manager");
  await manager.getByRole("button", { name: "Approvals", exact: true }).click();
  await expect(manager.getByRole("heading", { name: "Approvals queue" })).toBeVisible();
  await expect(manager.getByRole("button", { name: `Review Cape Town ${id}` })).toHaveCount(0);

  const pane = humanPane(traveller);
  const submit = pane.getByRole("button", { name: "Confirm and submit for approval" });
  await submit.click();
  const reason = pane.getByLabel("Reason for going outside travel policy");
  await reason.fill("Too short");
  await submit.click();
  await expect(pane.getByRole("alert").filter({ hasText: "at least 10 characters" })).toBeVisible();
  expect((await getTrip(traveller, id)).stage).toBe("plan");
  await reason.fill(REASON);
  await submit.click();
  await expect(currentStep(traveller)).toContainText("Manager");

  // Leave the queue first: clicking the page you are on does not reload it (known defect).
  await manager.getByRole("button", { name: "My Trips", exact: true }).click();
  await expect(manager.getByRole("heading", { name: "My Trips" })).toBeVisible();
  const row = await approvalsRow(manager, "Cape Town", id);
  await expect(row).toContainText("Your decision");
  await row.click();
  const sheet = approvalSheet(manager);
  await expect(sheet).toContainText(new RegExp(`Requested by\\s*${fullName(employee)}`, "i"));
  await expectInFirstScreen(manager, {
    amount: sheet.getByTestId("decision-explanation"),
    reason: sheet.getByTestId("policy-justification"),
    approve: sheet.getByRole("button", { name: "Approve", exact: true }),
    decline: sheet.getByRole("button", { name: "Decline", exact: true }),
  });
  await expect(sheet.getByTestId("policy-justification")).toContainText(REASON);
});

test("two-step approval: the department head's and the CFO's own pages fit 1440×900", async ({ signInAs }) => {
  const traveller = await signInAs("employee");
  const id = await startTile(traveller, "Start two-step approval");
  const head = await signInAs("manager");
  await (await approvalsRow(head, "Lagos", id)).click();
  let sheet = approvalSheet(head);
  await expectInFirstScreen(head, {
    amount: sheet.getByTestId("decision-explanation"),
    reason: sheet.getByTestId("policy-justification"),
    approve: sheet.getByRole("button", { name: "Approve as department head", exact: true }),
    decline: sheet.getByRole("button", { name: "Decline as department head", exact: true }),
  });
  await sheet.getByRole("button", { name: "Approve as department head", exact: true }).click();
  await expect(currentStep(head)).toContainText(/Finance|CFO/);

  const cfo = await signInAs("cfo");
  await (await approvalsRow(cfo, "Lagos", id)).click();
  sheet = approvalSheet(cfo);
  await expectInFirstScreen(cfo, {
    amount: sheet.getByTestId("decision-explanation"),
    reason: sheet.getByTestId("policy-justification"),
    approve: sheet.getByRole("button", { name: "Approve as CFO", exact: true }),
    decline: sheet.getByRole("button", { name: "Decline as CFO", exact: true }),
  });
  // Decline without a note is blocked here too.
  await sheet.getByRole("button", { name: "Decline as CFO", exact: true }).click();
  await expect(cfo.getByText("Add a reason before declining.", { exact: false })).toBeVisible();
  expect((await getTrip(cfo, id)).stage).toBe("finance-approve");
});
