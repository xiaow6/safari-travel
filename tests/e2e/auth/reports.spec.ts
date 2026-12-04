import { humanPane } from "../fixtures";
import { checkReportAgainstApi, openReports } from "../report-helpers";
import { expect, startTile, test } from "./auth-fixtures";

/**
 * Reports → Travel spend with sign-in required: who may open it, and that the
 * page and its CSV say what the API says once a paid trip exists.
 */

test("finance and the administrator see the report; it matches the API and the CSV after a paid trip", async ({ signInAs }) => {
  // A paid trip in this period: the self-service Durban booking, confirmed by the employee.
  const employee = await signInAs("employee");
  await startTile(employee, "Start self-service demo");
  await humanPane(employee).getByRole("button", { name: "Confirm my booking" }).click();
  await expect(employee.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });

  for (const key of ["finance", "admin"] as const) {
    const page = await signInAs(key);
    await openReports(page);
    const api = await checkReportAgainstApi(page);
    expect(api.spend.totalZar, `${key}: the paid trip is in the total`).toBeGreaterThanOrEqual(1840);
    expect(api.spend.tripCount).toBeGreaterThanOrEqual(1);
  }
});

test("the employee and the manager have no Reports entry, and the address shows no data", async ({ signInAs, allowResourceError }) => {
  allowResourceError(/^\/api\/reports\/summary$/, 403);
  for (const key of ["employee", "manager"] as const) {
    const page = await signInAs(key);
    await expect(page.getByRole("button", { name: "Reports", exact: true }), key).toHaveCount(0);
    await page.goto("/#reports");
    await expect(page.getByTestId("no-access"), key).toContainText("Finance and administrators only.");
    await expect(page.getByTestId("report-total")).toHaveCount(0);
    expect((await page.request.get("/api/reports/summary?from=2026-01&to=2026-12")).status(), key).toBe(403);
  }
});
