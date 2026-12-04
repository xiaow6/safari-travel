import { type Page } from "@playwright/test";
import { expect, test } from "./auth-fixtures";

/**
 * Typing a route into the address bar: someone without the role gets a clear
 * refusal on a working page (navigation and sign-out still there), never a
 * blank or broken page, and no console errors.
 */

const ADMIN_ROUTES = ["admin-users", "admin-policy", "admin-expense-rules", "admin-notifications"];

async function expectRefusal(page: Page, hash: string) {
  await page.goto(`/#${hash}`);
  const note = page.getByTestId("no-access");
  await expect(note, hash).toBeVisible();
  await expect(note).toContainText("Administrators only.");
  // Still a working workspace: navigation answers.
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.getByRole("button", { name: "My Trips", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
}

for (const key of ["employee", "finance", "manager"] as const) {
  test(`${key}: admin routes typed into the address bar are refused clearly`, async ({ signInAs }) => {
    const page = await signInAs(key);
    // No Administration group in their navigation.
    for (const label of ["Users", "Approval policy", "Expense rules", "Notifications"]) {
      await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);
    }
    for (const hash of ADMIN_ROUTES) await expectRefusal(page, hash);
  });
}

test("employee: the finance review route shows only their own questions, without finance decisions", async ({ signInAs }) => {
  const page = await signInAs("employee");
  await expect(page.getByRole("button", { name: "Expense review", exact: true })).toHaveCount(0);
  await page.goto("/#expense-review");
  await expect(page.getByRole("heading", { name: "Expense questions", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Approve |^Reject |back to the employee$/ })).toHaveCount(0);
});

test("employee: an unknown route falls back to a working page", async ({ signInAs }) => {
  const page = await signInAs("employee");
  await page.goto("/#admin-something-else");
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.getByRole("main")).not.toBeEmpty();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Hello, / })).toBeVisible();
});
