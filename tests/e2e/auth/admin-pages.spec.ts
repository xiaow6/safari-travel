import { randomBytes } from "node:crypto";
import { type Page } from "@playwright/test";
import { approvalSheet, humanPane, reviewerRow } from "../fixtures";
import { DURBAN_PROMPT, expect, fillLogin, fullName, getTrip, loginAlert, people, planTrip, signIn, test } from "./auth-fixtures";
import { guidedClaimForReview } from "./expense-helpers";

/**
 * Administration pages with real sign-in, by clicks only. Every test that
 * changes organisation settings puts them back before it ends, because all
 * tests of this project share one server and data file.
 */

async function openAdmin(page: Page, item: "Users" | "Approval policy" | "Expense rules" | "Notifications") {
  await page.getByRole("button", { name: item, exact: true }).click();
  await expect(page.getByRole("heading", { name: item, level: 1 })).toBeVisible();
}

test.describe("users", () => {
  test("invite a user, they set a password from the link and sign in; deactivating ends their session", async ({ page, newVisitor, allowResourceError }) => {
    await signIn(page, "admin");
    await openAdmin(page, "Users");

    const stamp = `${Date.now()}${randomBytes(2).toString("hex")}`;
    const first = "Thandi";
    const last = `Newhire${stamp.slice(-5)}`;
    const email = `e2e.newhire.${stamp}@sb.co.za`;
    await page.getByRole("button", { name: "New user" }).click();
    const panel = page.getByRole("complementary", { name: "User details" });
    await panel.getByLabel("First name").fill(first);
    await panel.getByLabel("Last name").fill(last);
    await panel.getByLabel("Work email").fill(email);
    await panel.getByLabel("Department").fill("Operations");
    await panel.getByLabel("Cost centre").fill("CC-OPS-FACILITIES-2026");
    await panel.getByRole("button", { name: "Create user" }).click();

    // The new person's panel: issue a setup link.
    await expect(panel.getByRole("heading", { name: `${first} ${last}` })).toBeVisible();
    await panel.getByRole("button", { name: "Create setup link" }).click();
    const link = panel.getByRole("textbox", { name: "Setup link" });
    await expect(link).toHaveValue(/\/set-password#token=[\w-]+$/);
    const url = await link.inputValue();

    // The person opens the link in their own browser and sets a password.
    const newcomer = await newVisitor();
    await newcomer.goto(url);
    await expect(newcomer.getByRole("heading", { name: "Set your password" })).toBeVisible();
    const password = randomBytes(24).toString("base64url");
    await newcomer.getByLabel("New password").fill(password);
    await newcomer.getByLabel("Confirm password").fill(password);
    await newcomer.getByRole("button", { name: "Set password" }).click();
    await expect(newcomer.getByRole("heading", { name: "Password set" })).toBeVisible();
    await expect(newcomer).toHaveURL(/\/login(?:[?#]|$)/, { timeout: 10_000 });
    await fillLogin(newcomer, email, password);
    await expect(newcomer.getByTestId("signed-in-user")).toContainText(`${first} ${last}`);

    // The link works once only.
    allowResourceError(/^\/api\/auth\/set-password$/, 400);
    const again = await newVisitor();
    await again.goto(url);
    await expect(again.getByRole("heading", { name: /Set your password|Link can't be used/ })).toBeVisible();

    // Admin deactivates them from the Users page.
    await panel.getByRole("button", { name: "Deactivate…" }).click();
    const confirm = panel.getByRole("group", { name: `Deactivate ${first} ${last}` });
    await confirm.getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(panel.getByText(/^Deactivated /)).toBeVisible();
    await expect(panel.getByRole("button", { name: "Reactivate" })).toBeVisible();

    // Their open session ends: the next navigation sends them to sign in.
    allowResourceError(/^\/api\/.*/, 401);
    await newcomer.getByRole("button", { name: "My Trips", exact: true }).click();
    // The page may already be leaving for /login on its own (it refreshes in the
    // background and gets a 401), so a reload that is interrupted is fine.
    await newcomer.reload().catch(() => undefined);
    await expect(newcomer).toHaveURL(/\/login(?:[?#]|$)/);
    await expect(newcomer.getByTestId("signed-in-user")).toHaveCount(0);
    await fillLogin(newcomer, email, password);
    await expect(loginAlert(newcomer)).toContainText("Invalid email or password.");
  });
});

test.describe("approval policy", () => {
  test("switching on two-step approval from R 1 sends the next request to the department head and then the CFO", async ({ page, signInAs }) => {
    const { manager, cfo } = people();
    await signIn(page, "admin");
    await openAdmin(page, "Approval policy");
    const form = page.getByRole("form", { name: "Approval policy" });
    const rule = form.getByRole("checkbox", { name: "Trip total is at or above" });
    await expect(rule).not.toBeChecked();
    try {
      await rule.check();
      await form.getByRole("textbox", { name: "Two-step approval from this total in rand" }).fill("1");
      await form.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Approval policy saved.", { exact: false })).toBeVisible();

      // A new request now needs two decisions.
      const employee = await signInAs("employee");
      const id = await planTrip(employee, DURBAN_PROMPT);
      await expect(reviewerRow(employee, "Department head")).toContainText(fullName(manager));
      await expect(reviewerRow(employee, "CFO")).toContainText(fullName(cfo));
      const trip = await getTrip(employee, id);
      expect(trip.stage).toBe("approve");
      expect((trip as unknown as { approvalWorkflow?: { kind: string } }).approvalWorkflow?.kind).toBe("dual");
    } finally {
      // Put the policy back for the other tests.
      await page.reload();
      await expect(page.getByRole("heading", { name: "Approval policy", level: 1 })).toBeVisible();
      if (await rule.isChecked()) {
        await rule.uncheck();
        await form.getByRole("button", { name: "Save changes" }).click();
        await expect(page.getByText("Approval policy saved.", { exact: false })).toBeVisible();
      }
    }

    // With the rule off again, the same request is a single manager decision.
    const employee = await signInAs("employee");
    await planTrip(employee, DURBAN_PROMPT);
    await expect(reviewerRow(employee, "Manager")).toContainText(fullName(manager));
    await expect(humanPane(employee).getByText(`${fullName(cfo)}`)).toHaveCount(0);
  });
});

test.describe("expense rules", () => {
  test("switching off 'Looks personal' stops the groceries receipt being flagged on a new claim", async ({ page, signInAs }) => {
    await signIn(page, "admin");
    await openAdmin(page, "Expense rules");
    const form = page.getByRole("form", { name: "Expense rules" });
    const toggle = form.getByRole("checkbox", { name: "Looks personal: on" });
    await expect(toggle).toBeChecked();

    // With the rule on, the groceries receipt waits for finance as "Looks personal".
    const finance = await signInAs("finance");
    const onClaim = await guidedClaimForReview(await signInAs("employee"), await signInAs("manager"));
    await finance.getByRole("button", { name: "Expense review", exact: true }).click();
    await expect(receipt(finance, "Spar groceries \\(snacks\\)", onClaim).getByRole("list", { name: "Why it was flagged" }))
      .toContainText("Looks personal");

    try {
      await toggle.uncheck();
      await form.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Expense rules saved.", { exact: false })).toBeVisible();
      await page.reload();
      await expect(toggle).not.toBeChecked();

      // A new claim screened with the rule off: the receipt passes automatically.
      const offClaim = await guidedClaimForReview(await signInAs("employee"), await signInAs("manager"));
      await finance.getByRole("button", { name: "My Trips", exact: true }).click();
      await finance.getByRole("button", { name: "Expense review", exact: true }).click();
      await expect(receipt(finance, "Truth Coffee", offClaim)).toBeVisible();
      await expect(receipt(finance, "Spar groceries \\(snacks\\)", offClaim)).toHaveCount(0);
      await finance.getByRole("group", { name: "Queue" }).getByRole("button", { name: /^Passed automatically \d+$/ }).click();
      await expect(receipt(finance, "Spar groceries \\(snacks\\)", offClaim)).toBeVisible();
    } finally {
      await page.reload();
      await expect(page.getByRole("heading", { name: "Expense rules", level: 1 })).toBeVisible();
      if (!(await toggle.isChecked())) {
        await toggle.check();
        await form.getByRole("button", { name: "Save changes" }).click();
        await expect(page.getByText("Expense rules saved.", { exact: false })).toBeVisible();
      }
    }
  });
});

const receipt = (page: Page, vendorPattern: string, claimId: string) =>
  page.getByRole("article", { name: new RegExp(`^${vendorPattern}, `) }).filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) });

test.describe("notifications", () => {
  test("lists messages by delivery state, and Retry sends a failed one again", async ({ page, signInAs }) => {
    // The e2e server's mail goes to a closed local port (playwright.config.ts):
    // the manager's mail fails, everyone else's is "Not sent" (allow-list).
    const { manager } = people();
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const managerPage = await signInAs("manager");
    await managerPage.goto(`/#trip/${id}`);
    await approvalSheet(managerPage).getByLabel("Decision note").fill("Not this quarter.");
    await approvalSheet(managerPage).getByRole("button", { name: "Decline", exact: true }).click();
    await expect(humanPane(managerPage).getByText("Trip cancelled")).toBeVisible();

    await signIn(page, "admin");
    await openAdmin(page, "Notifications");
    const states = page.getByRole("group", { name: "Delivery state" });
    const retry = page.getByRole("button", { name: new RegExp(`^Retry .*\\(${id}\\) to ${manager.email.replace(/[.]/g, "\\.")}$`) });

    // The request to the manager failed (delivery is asynchronous: refresh until it lands).
    await expect(async () => {
      await page.getByRole("button", { name: "Refresh" }).click();
      await states.getByRole("button", { name: /^Failed \d+$/ }).click();
      await expect(retry).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByText(`(${id})`, { exact: false }).first()).toBeVisible();

    // The decision mail to the traveller was suppressed by the allow-list.
    const { employee: owner } = people();
    const ownerRow = page.getByRole("button", { name: new RegExp(`^Retry .*\\(${id}\\) to ${owner.email.replace(/[.]/g, "\\.")}$`) });
    await expect(async () => {
      await page.getByRole("button", { name: "Refresh" }).click();
      await states.getByRole("button", { name: /^Not sent \d+$/ }).click();
      await expect(ownerRow).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    // Filtering really filters: the manager's failed message is not listed here.
    await expect(retry).toHaveCount(0);

    // Retry the failed one: it is attempted again (and fails again on the closed port).
    await states.getByRole("button", { name: /^Failed \d+$/ }).click();
    await retry.click();
    await expect(async () => {
      await page.getByRole("button", { name: "Refresh" }).click();
      await states.getByRole("button", { name: /^All \d+$/ }).click();
      const response = await page.request.get("/api/admin/notifications?pageSize=100");
      expect(response.ok()).toBe(true);
      const rows = (await response.json()).notifications as Array<{ tripId: string; to: string; status: string; manualRetries: number; attempts: number }>;
      const row = rows.find((item) => item.tripId === id && item.to === manager.email);
      expect(row?.manualRetries).toBe(1);
      expect(row?.status).toBe("failed");
    }).toPass({ timeout: 20_000 });
  });
});
