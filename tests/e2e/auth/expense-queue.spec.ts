import { type Page } from "@playwright/test";
import { expect, test } from "./auth-fixtures";
import { guidedClaimForReview } from "./expense-helpers";

/**
 * Expense exception queue with real sign-in: finance (Jacques Marais) sends a
 * receipt back with a question, the employee (Sipho van Rooyen) finds the
 * to-do on their Home and answers, finance approves. The finance Home KPI
 * "Receipts to decide" follows every step.
 */

const receiptsToDecide = (page: Page) => page.getByRole("button", { name: /^Receipts to decide: \d+\. Open expense review$/ });

async function financeCount(page: Page): Promise<number> {
  // Open Home afresh (from another page): Home does not poll, see known-defects.
  await page.getByRole("button", { name: "My Trips", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const kpi = receiptsToDecide(page);
  await expect(kpi).toBeVisible();
  const label = (await kpi.getAttribute("aria-label")) ?? "";
  return Number(/Receipts to decide: (\d+)/.exec(label)?.[1]);
}

const receiptCard = (page: Page, vendor: string, claimId: string) =>
  page.getByRole("article", { name: new RegExp(`^${vendor}, `) }).filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) });

test("finance sends a receipt back, the employee answers from Home, finance approves; Home counts follow", async ({ signInAs }) => {
  const employee = await signInAs("employee");
  const manager = await signInAs("manager");
  const claimId = await guidedClaimForReview(employee, manager);

  const finance = await signInAs("finance");
  const before = await financeCount(finance);
  expect(before).toBeGreaterThan(0);
  await receiptsToDecide(finance).click();
  await expect(finance.getByRole("heading", { name: "Expense review", level: 1 })).toBeVisible();
  const card = receiptCard(finance, "Truth Coffee", claimId);
  await expect(card).toContainText("Sipho van Rooyen");
  const question = "Who did you meet over coffee on the 23rd?";
  await card.getByLabel("Note, or question for the employee").fill(question);
  await card.getByRole("button", { name: "Send Truth Coffee back to the employee" }).click();
  await expect(card).toHaveCount(0);

  expect(await financeCount(finance)).toBe(before - 1);
  await expect(finance.getByRole("region", { name: "Expense reconciliation" })).toContainText(/1 waiting on employee/);

  // The employee's Home shows the question as a to-do.
  await employee.getByRole("button", { name: "Home", exact: true }).click();
  const todo = employee.getByRole("button", { name: "Answer finance about Truth Coffee" });
  await expect(todo).toBeVisible();
  await todo.click();
  await expect(employee.getByRole("heading", { name: "Expense questions", level: 1 })).toBeVisible();
  const asked = receiptCard(employee, "Truth Coffee", claimId);
  await expect(asked).toContainText(question);
  // Finance's decision buttons are not the employee's.
  await expect(asked.getByRole("button", { name: "Approve Truth Coffee" })).toHaveCount(0);
  await asked.getByLabel("Your answer").fill("Client coffee with the FSCA liaison before the review.");
  await asked.getByRole("button", { name: "Send answer" }).click();
  await expect(asked).toHaveCount(0);
  await employee.getByRole("button", { name: "Home", exact: true }).click();
  await expect(employee.getByRole("button", { name: "Answer finance about Truth Coffee" })).toHaveCount(0);

  // Back with finance, with the answer; approve.
  expect(await financeCount(finance)).toBe(before);
  await receiptsToDecide(finance).click();
  const answered = receiptCard(finance, "Truth Coffee", claimId);
  await expect(answered).toContainText("Client coffee with the FSCA liaison");
  await answered.getByRole("button", { name: "Approve Truth Coffee" }).click();
  await expect(answered).toHaveCount(0);
  expect(await financeCount(finance)).toBe(before - 1);
});
