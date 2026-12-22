import { type Page } from "@playwright/test";
import { type AccountKey } from "./accounts";
import { expect, test } from "./auth-fixtures";

/**
 * A brand-new organisation (made with the create-org / create-admin script
 * functions in prepare-data.ts): its first administrator sees, on every main
 * page, one sentence and one action that works. The first-run checklist on
 * Home is per role, can be hidden, and stays hidden after a reload.
 * The empty pages need the new organisation untouched: this file sorts before
 * known-defects.spec.ts, whose round-8 pin starts a guided trip there.
 */

const sidebar = (page: Page) => page.getByRole("complementary", { name: "Main navigation" }).getByRole("navigation");
async function open(page: Page, entry: string) {
  await sidebar(page).getByRole("button", { name: entry, exact: true }).click();
}

interface EmptyPage { entry: string; sentence: RegExp; action: { role: "button" | "link"; name: string }; lands: (page: Page) => Promise<void> }
const heading = (name: string) => async (page: Page) => { await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible(); };

const EMPTY_PAGES: EmptyPage[] = [
  { entry: "AI Hub", sentence: /^No trips are in progress; describe one above or start a ready-made scenario\./, action: { role: "button", name: "Describe a trip" },
    lands: async (page) => { await expect(page.getByRole("textbox", { name: "Describe your business trip" })).toBeFocused(); } },
  { entry: "My Trips", sentence: /^You have no trips yet;/, action: { role: "button", name: "Plan a trip" },
    lands: async (page) => { await expect(page.getByRole("textbox", { name: "Describe your business trip" })).toBeVisible(); } },
  { entry: "Approvals", sentence: /^Nothing is waiting for a decision;/, action: { role: "button", name: "Open My Trips" }, lands: heading("My Trips") },
  { entry: "Expense review", sentence: /^Nothing needs a decision\./, action: { role: "link", name: "Open Expenses" }, lands: heading("Expenses & VAT") },
  { entry: "Notifications", sentence: /^No e-mails yet\./, action: { role: "link", name: "Open Users" }, lands: heading("Users") },
  { entry: "Reports", sentence: /^No trip was paid in this period/, action: { role: "link", name: "Open Approvals" }, lands: heading("Approvals queue") },
];

test.describe("a brand-new organisation's first administrator", () => {
  for (const item of EMPTY_PAGES) {
    test(`${item.entry}: one sentence and one working action`, async ({ signInAs }) => {
      const page = await signInAs("freshAdmin");
      await open(page, item.entry);
      await expect(page.getByRole("main").getByText(item.sentence).first()).toBeVisible();
      const action = page.getByRole("main").getByRole(item.action.role, { name: item.action.name, exact: true });
      await expect(action).toHaveCount(1);
      await action.click();
      await item.lands(page);
    });
  }

  test("Expenses: each empty list says so and offers its own way on", async ({ signInAs }) => {
    const page = await signInAs("freshAdmin");
    await open(page, "Expenses");
    const queue = page.getByRole("region", { name: "Reconciliation queue" });
    await expect(queue).toContainText("Nothing to reconcile;");
    const done = page.getByRole("region", { name: "Completed reconciliations" });
    await expect(done).toContainText("No reconciliation is finished yet;");
    await done.getByRole("button", { name: "Open Expense review" }).click();
    await expect(page.getByRole("heading", { name: "Expense review", level: 1 })).toBeVisible();
    await open(page, "Expenses");
    await queue.getByRole("button", { name: "Find a booked trip" }).click();
    await expect(page.getByRole("heading", { name: "My Trips", level: 1 })).toBeVisible();
  });
});

const CHECKLISTS: Array<{ key: AccountKey; title: string | RegExp; steps: number }> = [
  { key: "peer", title: "Getting started", steps: 4 },
  { key: "manager", title: "Getting started as an approver", steps: 3 },
  { key: "cfo", title: "Getting started as an approver", steps: 3 },
  { key: "finance", title: "Your first week in finance", steps: 3 },
  { key: "freshAdmin", title: "Set up Safiri for your organisation", steps: 5 },
];

test.describe("first-run checklist", () => {
  for (const { key, title, steps } of CHECKLISTS) {
    test(`${key}: their own checklist; hiding it lasts after a reload`, async ({ signInAs }) => {
      const page = await signInAs(key);
      const checklist = page.getByTestId("first-run-checklist");
      await expect(checklist.getByRole("heading", { level: 2 })).toHaveText(title);
      await expect(checklist.getByRole("button", { name: /^Step \d+: / })).toHaveCount(steps);
      await expect(checklist).toContainText(new RegExp(`\\d of ${steps} done`));
      await checklist.getByRole("button", { name: /^(Hide this checklist|Close)$/ }).click();
      await expect(checklist).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByTestId("first-run-checklist")).toHaveCount(0);
    });
  }

  test("a step's button opens its page", async ({ signInAs }) => {
    const page = await signInAs("freshAdmin");
    const checklist = page.getByTestId("first-run-checklist");
    await checklist.getByRole("button", { name: "Step 2: Save the approval policy" }).click();
    await expect(page.getByRole("heading", { name: "Approval policy", level: 1 })).toBeVisible();
  });
});
