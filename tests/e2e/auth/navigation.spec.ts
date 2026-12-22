import { type Page } from "@playwright/test";
import { type AccountKey } from "./accounts";
import { expect, test } from "./auth-fixtures";

/**
 * The sidebar for each role: exactly its own entries, and every entry opens a
 * real page (a level-1 heading, no "not available" note, no placeholder).
 * "Product reference" is a toggle that reveals the design-reference pages;
 * in a signed-in workspace only administrators have it (round 9, D3).
 */

const WORK = ["Home", "AI Hub", "My Trips", "Approvals", "Expenses"];
// Round 11: "Travel desk" (administrators and the travel desk permission) and
// "Who is travelling" (administrators, finance, managers and above) sit after Approvals.
const work = (...after: string[]) => ["Home", "AI Hub", "My Trips", "Approvals", ...after, "Expenses"];
const ADMIN = [...work("Travel desk", "Who is travelling"), "Expense review", "Users", "Organisation", "Approval policy", "Hotel caps", "Destinations", "Expense rules", "Cost centres", "Exchange rates", "Reports", "Pilot readiness", "Notifications", "Audit trail", "Feedback", "Product reference"];
const EXPECTED: Record<AccountKey, string[]> = {
  // The "employee" account is a director in the seed (USR-sipho): it sees its reporting line travelling.
  employee: work("Who is travelling"),
  manager: work("Who is travelling"),
  cfo: work("Who is travelling"),
  peer: [...WORK],
  assistant: [...WORK],
  lockout: [...WORK],
  companion: [...WORK],
  finance: [...work("Who is travelling"), "Expense review", "Reports"],
  freshAdmin: ADMIN,
  admin: ADMIN,
};
const REFERENCE = ["Product blueprint", "Onboarding", "Budget"];

const sidebar = (page: Page) => page.getByRole("complementary", { name: "Main navigation" }).getByRole("navigation");

async function entries(page: Page): Promise<string[]> {
  return (await sidebar(page).getByRole("button").allInnerTexts()).map((text) => text.trim());
}

async function expectRealPage(page: Page, entry: string, { reference = false } = {}) {
  await sidebar(page).getByRole("button", { name: entry, exact: true }).click();
  const main = page.getByRole("main");
  // The Placeholder component has no level-1 heading, so the heading check catches it ("placeholder" is a word in rule texts).
  // Design-reference pages are mock-ups without a page heading (see known-defects); they must still render.
  if (reference) await expect(main, `${entry} renders`).toContainText(/\S{3,}/);
  else await expect(main.getByRole("heading", { level: 1 }).first(), `${entry} has a page heading`).toBeVisible();
  await expect(page.getByTestId("no-access"), `${entry} is not refused`).toHaveCount(0);
  await expect(main.getByText(/coming soon|not available yet/i), `${entry} is not a placeholder`).toHaveCount(0);
}

for (const key of ["employee", "manager", "cfo", "finance", "admin"] as const) {
  test(`${key}: the sidebar lists only this role's entries and each opens a real page`, async ({ signInAs }) => {
    const page = await signInAs(key);
    await expect(sidebar(page).getByRole("button", { name: "Home", exact: true })).toBeVisible();
    expect(await entries(page)).toEqual(EXPECTED[key]);
    for (const entry of EXPECTED[key].filter((name) => name !== "Product reference")) await expectRealPage(page, entry);

    if (!EXPECTED[key].includes("Product reference")) {
      await expect(sidebar(page).getByRole("button", { name: "Product reference", exact: true })).toHaveCount(0);
      return;
    }
    await sidebar(page).getByRole("button", { name: "Product reference", exact: true }).click();
    for (const entry of REFERENCE) await expectRealPage(page, entry, { reference: true });
  });
}
