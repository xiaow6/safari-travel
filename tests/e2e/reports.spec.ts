import { checkReportAgainstApi, openReports } from "./report-helpers";
import { expect, humanPane, openHub, test } from "./fixtures";

/** Reports → Travel spend in the scripted demo (no sign-in; the page acts as the demo finance user). */

test("demo: the report after a paid trip matches the API and its CSV, and says the data is simulated", async ({ page }) => {
  await openHub(page);
  await page.getByRole("button", { name: "Start self-service demo" }).click();
  await humanPane(page).getByRole("button", { name: "Confirm my booking" }).click();
  await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });

  await openReports(page);
  const api = await checkReportAgainstApi(page, "&actorId=USR-finance");
  expect(api.dataBasis.simulated).toBe(true);
  expect(api.spend.totalZar).toBeGreaterThanOrEqual(1840);
});
