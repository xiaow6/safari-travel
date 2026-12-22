import { randomBytes } from "node:crypto";
import { type Page } from "@playwright/test";
import { DURBAN_PROMPT, expect, planTrip, test } from "./auth-fixtures";

/*
 * Round 10 (V1) administration pages, by clicks: Organisation, Cost centres,
 * Exchange rates and Audit trail load and save. Each test puts back what it
 * changed (one server and data file for the whole project).
 */

async function openAdmin(page: Page, item: "Organisation" | "Cost centres" | "Exchange rates" | "Audit trail") {
  await page.getByRole("button", { name: item, exact: true }).click();
  await expect(page.getByRole("heading", { name: item, level: 1 })).toBeVisible();
}

test("Organisation: the short name is saved and shown, then cleared again", async ({ signInAs }) => {
  const admin = await signInAs("admin");
  await openAdmin(admin, "Organisation");
  const form = admin.getByRole("form", { name: "Organisation" });
  await expect(form.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Standard Bank Group");
  const short = form.getByLabel(/^Short name/);
  const before = await short.inputValue();
  const save = form.getByRole("button", { name: "Save organisation" });
  await expect(save).toBeDisabled();
  try {
    await short.fill("SB e2e");
    await save.click();
    await expect(admin.getByTestId("organisation-result")).toHaveAttribute("role", "status");
    await admin.reload();
    await expect(admin.getByRole("form", { name: "Organisation" }).getByLabel(/^Short name/)).toHaveValue("SB e2e");
    expect(((await (await admin.request.get("/api/admin/organisation")).json()) as { organization: { shortName: string | null } }).organization.shortName).toBe("SB e2e");
    // Where the short name shows is pinned in known-defects.spec.ts (round 10).
  } finally {
    const current = await admin.getByRole("form", { name: "Organisation" }).getByLabel(/^Short name/);
    if (await current.inputValue() !== before) {
      await current.fill(before);
      await admin.getByRole("form", { name: "Organisation" }).getByRole("button", { name: "Save organisation" }).click();
      await expect(admin.getByTestId("organisation-result")).toHaveAttribute("role", "status");
    }
  }
});

test("Cost centres: add one, change its budget, delete it", async ({ signInAs }) => {
  const admin = await signInAs("admin");
  await openAdmin(admin, "Cost centres");
  const code = `CC-E2E-${randomBytes(2).toString("hex").toUpperCase()}`;
  await admin.getByRole("button", { name: "Add cost centre" }).click();
  const form = admin.getByRole("form", { name: "New cost centre" });
  await form.getByLabel("Code").fill(code);
  await form.getByLabel("Name (optional)").fill("End-to-end check");
  await form.getByLabel("Budget for the year (R)").fill("125000");
  await form.getByRole("button", { name: "Add cost centre" }).click();
  await expect(admin.getByTestId("cost-centres-result")).toHaveAttribute("role", "status");
  const table = admin.getByRole("region", { name: "Cost centres" });
  const row = table.getByRole("row").filter({ has: admin.getByRole("rowheader", { name: code, exact: true }) });
  await expect(row).toContainText("End-to-end check");
  await expect(row).toContainText(/R\s125\s000/);

  await row.getByRole("button", { name: `Change ${code}` }).click();
  const change = admin.getByRole("form", { name: `Change cost centre ${code}` });
  await change.getByLabel("Budget for the year (R)").fill("150000");
  await change.getByRole("button", { name: "Save cost centre" }).click();
  await expect(admin.getByTestId("cost-centres-result")).toHaveAttribute("role", "status");
  await expect(row).toContainText(/R\s150\s000/);

  admin.once("dialog", (dialog) => void dialog.accept());
  await row.getByRole("button", { name: `Delete ${code}` }).click();
  await expect(table.getByRole("rowheader", { name: code, exact: true })).toHaveCount(0);
});

test("Exchange rates: add a rate, see it as the latest, remove it", async ({ signInAs }) => {
  const admin = await signInAs("admin");
  await openAdmin(admin, "Exchange rates");
  const form = admin.getByRole("form", { name: "Add a rate" });
  await form.getByLabel("Currency").selectOption("BWP");
  await form.getByLabel("Date").fill("2026-09-10");
  await form.getByLabel("Rand for 1 BWP").fill("1.3125");
  await form.getByRole("button", { name: "Save rate" }).click();
  await expect(admin.getByTestId("fx-result")).toHaveAttribute("role", "status");
  await expect(admin.getByRole("list", { name: "Latest rate per currency" })).toContainText("1 BWP");
  const all = admin.getByRole("region", { name: "All rates" });
  const remove = all.getByRole("button", { name: /^Remove BWP rate of 10 Sept? 2026$/ });
  await expect(remove).toBeVisible();
  admin.once("dialog", (dialog) => void dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("Audit trail: entries load, and the reference filter finds a trip's entries", async ({ signInAs, allowResourceError }) => {
  // The seed's entry asks for a person named by the organisation id (pinned in
  // known-defects.spec.ts, round 10); everything else must load cleanly.
  allowResourceError(/^\/api\/admin\/users\/ORG-/, 404);
  const owner = await signInAs("employee");
  const id = await planTrip(owner, DURBAN_PROMPT);
  const admin = await signInAs("admin");
  await openAdmin(admin, "Audit trail");
  const entries = admin.getByTestId("audit-entries");
  await expect(entries.getByRole("row").nth(1)).toBeVisible();
  await admin.getByRole("form", { name: "Filter the audit trail" }).getByLabel("Reference").fill(id);
  const rows = entries.locator("tbody tr");
  await expect.poll(async () => {
    const texts = await rows.allInnerTexts();
    return texts.length > 0 && texts.every((text) => text.includes(id));
  }, { timeout: 10_000 }).toBe(true);
  await expect(entries.getByRole("button", { name: id, exact: true }).first()).toBeVisible();
});
