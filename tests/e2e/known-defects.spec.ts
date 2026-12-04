import { test as base } from "@playwright/test";
import { guidedClaim } from "./demo-helpers";
import { approvalSheet, expect, humanPane, openHub, planOverPolicyTrip, test, watchConsole } from "./fixtures";

/**
 * Real application defects found by this suite. Application code is out of
 * scope for the test work, so each defect is pinned with `test.fail`: the test
 * describes the correct behaviour and is expected to fail today. When the app
 * is fixed, Playwright reports it as "unexpectedly passed" — then drop the
 * `test.fail` and remove the matching entry from KNOWN_DEFECT_URLS.
 */

base("every page load is free of 404 resource errors (missing favicon)", async ({ playwright, browserName, channel, baseURL }) => {
  // Fixed by app/icon.svg; kept as a regression test. Original repro: `npm run demo`, open http://localhost:3000 in desktop Chrome, open
  // DevTools → Console: "Failed to load resource: 404" for /favicon.ico.
  // The app ships no app/icon.* or app/favicon.ico, and layout.tsx declares
  // no icon, so the browser's default request fails on every load.
  // Chrome caches the icon lookup per browser profile, so earlier tests in the
  // shared browser would hide it. A fresh browser sees a first visit.
  const browser = await playwright[browserName].launch({ channel });
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  const problems = watchConsole(page);
  // Chrome fetches the icon itself, outside Playwright's network events, so
  // wait (up to 5 s) for the console report rather than for a response.
  const resourceError = page.waitForEvent("console", {
    predicate: (msg) => /Failed to load resource/.test(msg.text()), timeout: 5_000,
  }).catch(() => null);
  await openHub(page);
  await resourceError;
  const failed = problems.filter((problem) => problem.url).map((problem) => problem.url);
  await browser.close();
  expect(failed).toEqual([]);
});

/*
 * Defects found in round 6 (policy reason, approval page, expense queue).
 * Each test states the correct behaviour and is expected to fail today.
 */

test.describe("round 6 defects", () => {
  test("over-policy plan: the reason box and the exception show before the first submit", async ({ page }) => {
    // Medium. Repro: Hub → "Take 5 of my team to Cape Town from 2030-09-17 to
    // 2030-09-19 for the FSCA review." → answer "Johannesburg". The server
    // holds the trip (trip.submissionHold, R02-tier-cap: R 40 750 over the
    // R 35 000 Tier 3 cap), but every cart line says "In policy" and there is
    // no reason box until "Confirm and submit for approval" gets a 422 (which
    // also logs a console error). Likely: components/safiri/stage-views.tsx
    // (needsReason reads only policyGate and per-leg results, not
    // trip.submissionHold).
    test.fail();
    await openHub(page);
    await planOverPolicyTrip(page, "");
    await expect(humanPane(page).getByLabel("Reason for going outside travel policy")).toBeVisible({ timeout: 3_000 });
  });

  test("expense rule 'Differs from booking' compares a receipt with the matching booked amount", async ({ page }) => {
    // Medium (wrong number). Repro: guided demo → Approve → Finish booking →
    // Reconcile expenses → Expense review. "FlySafair · FA213" (R 1 480, one
    // traveller's outbound fare) is flagged high priority: "the booking with
    // that supplier was R 12 420,00" — the sum of both FlySafair legs for all
    // five travellers. Every guided claim raises this false exception.
    // Likely: lib/expenses/rules/booking-mismatch.ts (sums all legs of the
    // supplier instead of matching the leg and traveller).
    test.fail();
    const claimId = await guidedClaim(page);
    await page.getByRole("button", { name: "Expense review", exact: true }).click();
    const flight = page.getByRole("article", { name: /^FlySafair · FA213, / })
      .filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) });
    // Wait until this claim's cards are listed before judging the flight receipt.
    await expect(page.getByRole("article", { name: /^Truth Coffee, / })
      .filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) })).toBeVisible();
    await expect(flight).toHaveCount(0);
  });

  test("the traveller's reason is dated on the demo business calendar, like the quote beside it", async ({ page, allowResourceError }) => {
    // Low. Repro: submit the over-policy trip with a reason; the approval sheet
    // says "Given <today's real date> when the request was submitted" next to
    // "QUOTE … until Wed 16 Sept, 11:00 SAST" (business date 15 Sept 2026),
    // so the reason looks given after the quote expired. Likely:
    // components/safiri/stage-views.tsx (formats policyJustification.at, a
    // real-clock timestamp, without the demo calendar).
    test.fail();
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 422);
    await openHub(page);
    await planOverPolicyTrip(page, "");
    const pane = humanPane(page);
    await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
    await pane.getByLabel("Reason for going outside travel policy").fill("Quarterly FSCA review needs the whole team.");
    await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
    const reason = approvalSheet(page).getByTestId("policy-justification");
    await expect(reason).toContainText("Quarterly FSCA review");
    await expect(reason).toContainText("15 Sept 2026", { timeout: 2_000 });
  });
});
