import { type Page } from "@playwright/test";
import { clickOp, humanPane, rand } from "../fixtures";
import { expect, getTrip, test } from "./auth-fixtures";
import { PNG, addReceipt, soloClaim, submitClaim } from "./receipt-helpers";

/**
 * One expense claim from empty to the posted journal through the pages only:
 * the employee types in receipts, finance sends the flagged one back, the
 * employee answers from Home, finance approves and runs the claim to the
 * journal.
 */

const card = (page: Page, vendor: string, claimId: string) =>
  page.getByRole("article", { name: new RegExp(`^${vendor}, `) }).filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) });

test("a claim goes from empty to a posted journal by clicks alone", async ({ signInAs }) => {
  const employee = await signInAs("employee");
  const claimId = await soloClaim(employee);
  const pane = humanPane(employee);
  await expect(pane.getByText("No receipts attached to this trip.")).toBeVisible();

  // Receipts typed in by the employee: the taxi is complete, the coffee has no document.
  await addReceipt(employee, {
    supplier: "Bolt · airport → office", category: "Ground transport", amount: "230", vat: "30", invoice: "Abridged tax invoice",
    supplierVat: "4123456789", invoiceNumber: "BOLT-77", file: { name: "bolt.png", mimeType: "image/png", buffer: PNG },
  });
  await addReceipt(employee, { supplier: "Truth Coffee", amount: "76", purpose: "Coffee before the client meeting" });
  await expect(pane.getByText("2 receipts")).toBeVisible();
  // D4: nothing reaches finance until the employee submits the claim.
  await submitClaim(employee, claimId);

  // The claimant's own page after submitting: finance decides, so there is no
  // business/personal choice for the employee (it was refused with a 403).
  const mine = pane.getByTestId("claim-with-finance");
  await expect(mine).toContainText("Submitted to finance");
  await expect(mine.getByTestId("claimant-flag")).toContainText("Being checked by finance");
  await expect(pane.getByRole("button", { name: "Business", exact: true })).toHaveCount(0);
  await expect(mine.getByLabel("Your answer")).toHaveCount(0);

  // Finance: the coffee waits for a decision; send it back with a question.
  const finance = await signInAs("finance");
  await finance.getByRole("button", { name: "Expense review", exact: true }).click();
  const coffee = card(finance, "Truth Coffee", claimId);
  await expect(coffee).toBeVisible();
  await expect(card(finance, "Bolt · airport → office", claimId)).toHaveCount(0);
  await coffee.getByLabel("Note, or question for the employee").fill("Please attach the slip or tell us who you met.");
  await coffee.getByRole("button", { name: "Send Truth Coffee back to the employee" }).click();
  await expect(coffee).toHaveCount(0);

  // Once finance has asked, the claim page shows the question and an answer box.
  await employee.reload();
  await expect(mine.getByTestId("claimant-flag")).toContainText("Please attach the slip");
  await expect(mine.getByLabel("Your answer")).toBeVisible();

  // Employee answers from Home.
  await employee.getByRole("button", { name: "Home", exact: true }).click();
  await employee.getByRole("button", { name: "Answer finance about Truth Coffee" }).click();
  const asked = card(employee, "Truth Coffee", claimId);
  await expect(asked).toContainText("Please attach the slip");
  await asked.getByLabel("Your answer").fill("Met the client's CFO; the café gave no slip.");
  await asked.getByRole("button", { name: "Send answer" }).click();
  await expect(asked).toHaveCount(0);

  // Finance approves it with the answer in view.
  await finance.getByRole("button", { name: "Home", exact: true }).click();
  await finance.getByRole("button", { name: "Expense review", exact: true }).click();
  const answered = card(finance, "Truth Coffee", claimId);
  await expect(answered).toContainText("Met the client's CFO");
  await answered.getByRole("button", { name: "Approve Truth Coffee" }).click();
  await expect(answered).toHaveCount(0);

  // Finance runs the claim to the journal.
  await finance.getByRole("button", { name: "Expenses", exact: true }).click();
  await finance.getByRole("region", { name: "Reconciliation queue" }).getByRole("button", { name: `Open Durban ${claimId}` }).click();
  const financePane = humanPane(finance);
  // Submitted claims open at "Review exceptions": the claim total is in the header.
  await expect(finance.getByRole("main")).toContainText(rand(306));
  await clickOp(finance, "Continue to VAT summary");
  await expect(financePane.getByText(rand(30)).first()).toBeVisible();
  await clickOp(finance, "Review simulated journal");
  await expect(financePane.getByText(/JE-[0-9A-F]+/)).toBeVisible();
  await clickOp(finance, "Finish reconciliation");
  await expect(financePane.getByText("Expenses reconciled")).toBeVisible();
  expect((await getTrip(finance, claimId)).stage).toBe("done");
  await finance.getByRole("button", { name: "Expenses", exact: true }).click();
  await expect(finance.getByRole("region", { name: "Completed reconciliations" }).getByRole("button", { name: new RegExp(claimId) })).toBeVisible();

  // The employee sees it reconciled.
  await employee.goto(`/#trip/${claimId}`);
  await expect(pane.getByText("Expenses reconciled")).toBeVisible();
});
