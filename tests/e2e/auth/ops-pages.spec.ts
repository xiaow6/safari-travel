import { randomBytes } from "node:crypto";
import { approvalSheet } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, expectBookedAsApprover, fullName, people, planTrip, test } from "./auth-fixtures";

/*
 * Round 11 pilot-operations pages, by clicks: Who is travelling, and the
 * Feedback button with the administrator's Feedback page.
 */

test("Who is travelling: the manager sees her report's booked trip by destination, without amounts", async ({ signInAs }) => {
  const { employee } = people();
  const owner = await signInAs("employee");
  const id = await planTrip(owner, DURBAN_PROMPT);
  const manager = await signInAs("manager");
  await (await approvalsRow(manager, "Durban", id)).click();
  await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
  await expectBookedAsApprover(manager);

  await manager.getByRole("button", { name: "Who is travelling", exact: true }).click();
  await expect(manager.getByRole("heading", { name: "Who is travelling", level: 1 })).toBeVisible();
  // The trip (6–7 Oct) is outside the first week from the demo date (15 Sept).
  await manager.getByRole("form", { name: "Period and filters" }).getByRole("button", { name: "Next 30 days" }).click();
  const durban = manager.getByRole("region", { name: "In Durban" });
  const row = durban.getByRole("row").filter({ hasText: fullName(employee) }).filter({ hasText: id });
  await expect(row).toBeVisible();
  await expect(row).toContainText("6–7 Oct 2026");
  await expect(manager.getByRole("main")).not.toContainText(/R\s\d/);

  // Search narrows it to the person.
  await manager.getByRole("form", { name: "Period and filters" }).getByRole("searchbox", { name: "Search" }).fill(employee.lastName);
  await expect(row).toBeVisible();
  await expect(manager.getByTestId("travelling-city").getByRole("row").filter({ hasNotText: employee.lastName }).filter({ has: manager.getByRole("rowheader") })).toHaveCount(0);
});

test("Feedback: an employee sends a note; the administrator marks it handled and can reopen it", async ({ signInAs }) => {
  const { employee } = people();
  const text = `E2E feedback ${randomBytes(3).toString("hex")}: the Durban hotel list was hard to compare.`;
  const sender = await signInAs("employee");
  await sender.getByRole("button", { name: "My Trips", exact: true }).click();
  await sender.getByTestId("feedback-button").click();
  const dialog = sender.getByRole("dialog", { name: "Send feedback" });
  await expect(dialog).toContainText("Sent with: this page");
  await expect(dialog.getByRole("button", { name: "Send note" })).toBeDisabled();
  await dialog.getByLabel("Your note").fill(text);
  await dialog.getByRole("button", { name: "Send note" }).click();
  await expect(dialog.getByRole("status")).toContainText("Your note went to your administrator");

  const admin = await signInAs("admin");
  await admin.getByRole("complementary", { name: "Main navigation" }).getByRole("navigation").getByRole("button", { name: "Feedback", exact: true }).click();
  await expect(admin.getByRole("heading", { name: "Feedback", level: 1 })).toBeVisible();
  const tabs = admin.getByRole("tablist", { name: "Which notes" });
  await admin.getByRole("searchbox", { name: "Search notes" }).fill(text.slice(0, 19));
  const note = admin.getByTestId("feedback-note").filter({ hasText: text });
  await expect(note).toContainText(fullName(employee));
  await note.getByLabel(`What was done about ${fullName(employee)}'s note`).fill("Shared with the product team.");
  await note.getByRole("button", { name: "Mark handled" }).click();
  await expect(note).toHaveCount(0);

  await tabs.getByRole("tab", { name: /^Handled \(\d+\)$/ }).click();
  await expect(note).toContainText("Handled by");
  await expect(note).toContainText("Note: Shared with the product team.");
  await note.getByRole("button", { name: "Mark as open again" }).click();
  await expect(note).toHaveCount(0);
  await tabs.getByRole("tab", { name: /^Open \(\d+\)$/ }).click();
  await expect(note.getByRole("button", { name: "Mark handled" })).toBeVisible();
});
