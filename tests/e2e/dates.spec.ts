import { type Page } from "@playwright/test";
import { guidedClaim } from "./demo-helpers";
import { expect, test } from "./fixtures";

/**
 * Demo mode runs on a fixed business calendar (15 September 2026 by
 * default). Business data on the main pages must not show the real current
 * month next to it. Reports is left out on purpose: its period still runs to
 * the real current month (known, accepted for now).
 * When the real year equals the business year only the month can tell them
 * apart; the year check applies when they differ.
 */

const BUSINESS = new Date(`${process.env.SAFIRI_DEMO_DATE || "2026-09-15"}T12:00:00Z`);
const NOW = new Date();

function realDatePatterns(): RegExp[] {
  const patterns: RegExp[] = [];
  if (NOW.getUTCMonth() !== BUSINESS.getUTCMonth() || NOW.getUTCFullYear() !== BUSINESS.getUTCFullYear()) {
    const long = NOW.toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
    const short = NOW.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
    patterns.push(new RegExp(`\\b(${long}|${short})\\b\\.?`));
  }
  if (NOW.getUTCFullYear() !== BUSINESS.getUTCFullYear()) patterns.push(new RegExp(`\\b${NOW.getUTCFullYear()}\\b`));
  return patterns;
}

/** Lines of visible text in main that mention the real month or year. */
async function realDateLines(page: Page): Promise<string[]> {
  const text = await page.getByRole("main").innerText();
  const patterns = realDatePatterns();
  return text.split("\n").map((line) => line.trim()).filter((line) => line && patterns.some((pattern) => pattern.test(line)));
}

test("no main page in the demo shows the real month next to business data", async ({ page }) => {
  test.skip(realDatePatterns().length === 0, "the real month is the business month; nothing to tell apart");
  // The guided flow plus seven pages takes close to the default 30 s (round 9 failure: timeout mid-wait).
  test.setTimeout(90_000);
  const claimId = await guidedClaim(page);
  const found: Record<string, string[]> = {};
  const look = async (where: string) => {
    await page.waitForTimeout(500);
    const lines = await realDateLines(page);
    if (lines.length) found[where] = lines;
  };

  await look(`expense claim ${claimId}`);
  for (const entry of ["AI Hub", "My Trips", "Approvals", "Expenses", "Expense review"]) {
    await page.getByRole("complementary", { name: "Main navigation" }).getByRole("button", { name: entry, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await look(entry);
  }
  await page.getByRole("button", { name: "My Trips", exact: true }).click();
  await page.getByRole("button", { name: /^Open Cape Town TRIP-\d+$/ }).first().click();
  await look("booked trip page");

  expect(found, "pages that show the real current month or year").toEqual({});
});
