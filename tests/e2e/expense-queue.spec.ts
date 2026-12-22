import { type Page } from "@playwright/test";
import { guidedClaim } from "./demo-helpers";
import { expect, test } from "./fixtures";

/**
 * Expense exception queue in the scripted demo: finance sends a receipt back
 * with a question, the employee answers on the same page, finance approves.
 * In demo mode one presenter plays both roles.
 */

const queueButton = (page: Page, label: string) =>
  page.getByRole("group", { name: "Queue" }).getByRole("button", { name: new RegExp(`^${label} \\d+$`) });

async function queueCount(page: Page, label: string): Promise<number> {
  const name = (await queueButton(page, label).textContent()) ?? "";
  return Number(/(\d+)\s*$/.exec(name.trim())?.[1]);
}

/** The receipt card for this claim (the queue may hold other claims' receipts). */
const receiptCard = (page: Page, vendor: string, claimId: string) =>
  page.getByRole("article", { name: new RegExp(`^${vendor}, `) }).filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) });

test("finance sends a receipt back, the employee answers, finance approves; the counts follow", async ({ page }) => {
  const claimId = await guidedClaim(page, { submit: true });
  await page.getByRole("button", { name: "Expense review", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Expense review", level: 1 })).toBeVisible();
  const card = receiptCard(page, "Truth Coffee", claimId);
  await expect(card).toBeVisible();
  const needs0 = await queueCount(page, "Needs a decision");
  const waiting0 = await queueCount(page, "Waiting on employee");
  const decided0 = await queueCount(page, "Decided");
  await expect(card.getByRole("list", { name: "Why it was flagged" })).toContainText("Not matched");

  // Send back without a question is not possible; with one it moves to the employee.
  await card.getByRole("button", { name: "Send Truth Coffee back to the employee" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Write what the employee should send or explain" })).toBeVisible();
  await expect(card.getByLabel("Note, or question for the employee")).toBeFocused();
  await expect(card).toBeVisible();
  expect(await queueCount(page, "Waiting on employee")).toBe(waiting0);
  const question = "Who did you meet over coffee on the 23rd?";
  await card.getByLabel("Note, or question for the employee").fill(question);
  await card.getByRole("button", { name: "Send Truth Coffee back to the employee" }).click();
  await expect(queueButton(page, "Waiting on employee")).toHaveText(new RegExp(`${waiting0 + 1}$`));
  await expect(queueButton(page, "Needs a decision")).toHaveText(new RegExp(`${needs0 - 1}$`));
  await expect(card).toHaveCount(0);

  // The employee's side: the question and an answer form.
  await queueButton(page, "Waiting on employee").click();
  const asked = receiptCard(page, "Truth Coffee", claimId);
  await expect(asked).toContainText(question);
  await asked.getByLabel("Your answer").fill("Client coffee with the FSCA liaison before the review.");
  await asked.getByRole("button", { name: "Send answer" }).click();
  await expect(queueButton(page, "Waiting on employee")).toHaveText(new RegExp(`${waiting0}$`));
  await expect(queueButton(page, "Needs a decision")).toHaveText(new RegExp(`${needs0}$`));

  // Back with finance, now carrying the answer; approve it.
  await queueButton(page, "Needs a decision").click();
  const answered = receiptCard(page, "Truth Coffee", claimId);
  await expect(answered).toContainText("Client coffee with the FSCA liaison");
  await answered.getByRole("button", { name: "Approve Truth Coffee" }).click();
  await expect(queueButton(page, "Decided")).toHaveText(new RegExp(`${decided0 + 1}$`));
  await expect(queueButton(page, "Needs a decision")).toHaveText(new RegExp(`${needs0 - 1}$`));
  await queueButton(page, "Decided").click();
  await expect(receiptCard(page, "Truth Coffee", claimId)).toBeVisible();
});
