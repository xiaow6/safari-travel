import { approvalSheet, humanPane, reviewerRow, watchConsole } from "../fixtures";
import { DURBAN_PROMPT, expect, planTrip, resourceStatus, signIn, test } from "./auth-fixtures";

/**
 * Defects specific to required sign-in that have been fixed, kept as
 * regression tests. A new defect is pinned here with `test.fail` until fixed.
 * Authorisation regressions at the API live in api-access.spec.ts.
 */

test("a setup link opens a page where the person can choose a password", async ({ page, newVisitor }) => {
  // Fixed: app/set-password/page.tsx now serves the link an administrator
  // generates with POST /api/admin/users/{id}/invite. Kept as a regression test.
  await signIn(page, "admin");
  const users = await (await page.request.get("/api/admin/users?status=active&pageSize=1&q=marais")).json();
  const invite = await page.request.post(`/api/admin/users/${users.users[0].id}/invite`, { data: {} });
  expect(invite.status()).toBe(201);
  const { path } = await invite.json() as { path: string };

  const visitor = await newVisitor();
  const response = await visitor.goto(path);
  expect(response?.status()).toBe(200);
  await expect(visitor.getByRole("heading", { name: /password/i })).toBeVisible();
  await expect(visitor.getByLabel(/password/i).first()).toBeVisible();
});

test("the sign-in page loads without console errors", async ({ newVisitor }) => {
  // Fixed: signed out, GET /api/auth/me answers 200 with user: null instead
  // of a 401 that Chrome logged on every visit. Kept as a regression test.
  const visitor = await newVisitor();
  const problems = watchConsole(visitor);
  await visitor.goto("/login");
  await expect(visitor.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(problems.filter((problem) => resourceStatus(problem) === 401)).toEqual([]);
});

/*
 * Defects found in round 6, pinned with test.fail (expected to fail today).
 */

test.describe("round 6 defects", () => {
  test("approving in a second tab after declining in the first explains the trip already changed", async ({ signInAs, allowResourceError }) => {
    // Medium. Repro: Sipho plans Durban; Lerato opens the trip in two tabs,
    // declines (with a note) in tab A, then clicks Approve in tab B. Tab B
    // says "You don't have access to this. Ask the trip owner or your
    // administrator if you need it." (a 403), keeps showing the Approve form
    // and never says the trip was declined. Expected: a conflict message
    // (the trip was already decided) and a refreshed page. Likely:
    // app/api/trips/[id]/advance/route.ts checks the acting reviewer before
    // expectedStage; components/safiri/live-trip-stage.tsx maps 403 to the
    // generic no-access message.
    test.fail();
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 403);
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 409);
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const tabA = await signInAs("manager");
    const tabB = await tabA.context().newPage();
    await tabA.goto(`/#trip/${id}`);
    await tabB.goto(`/#trip/${id}`);
    await approvalSheet(tabA).getByLabel("Decision note").fill("Not this quarter.");
    await approvalSheet(tabA).getByRole("button", { name: "Decline", exact: true }).click();
    await expect(humanPane(tabA).getByText("Trip cancelled")).toBeVisible();
    await approvalSheet(tabB).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(tabB.getByText(/already (been )?(declined|decided|changed)|was declined|Trip cancelled/i).first()).toBeVisible({ timeout: 5_000 });
    await expect(tabB.getByText("You don't have access to this.", { exact: false })).toHaveCount(0);
  });

  test("the traveller's open trip page shows the manager's decision without a reload", async ({ signInAs }) => {
    // Low (state not refreshing between two signed-in people). Repro: Sipho
    // keeps his Durban request open; Lerato approves it in her browser.
    // Sipho's page keeps "Waiting on Lerato Tshabalala" until he reloads or
    // navigates; the finance Home "Receipts to decide" behaves the same after
    // an employee answers, and so does the Approvals queue — even clicking
    // "Approvals" while on it keeps the old list ("Inbox zero"). Likely: components/safiri/live-trip-stage.tsx and
    // role-home.tsx load once and never poll or refetch on focus.
    test.fail();
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const manager = await signInAs("manager");
    await manager.goto(`/#trip/${id}`);
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(manager.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await employee.bringToFront();
    await expect(reviewerRow(employee, "Manager")).toContainText("Approved", { timeout: 15_000 });
  });

  test("the finance Home counts reconciliations in the demo business month", async ({ signInAs }) => {
    // Low. Repro: sign in as finance (business date Tue 15 Sept 2026, shown in
    // the Home date line). The KPI reads "Reconciled in December 2026" — the
    // real month — so September's work never counts there. Likely:
    // components/safiri/role-home.tsx (new Date() instead of the demo date).
    test.fail();
    const finance = await signInAs("finance");
    await expect(finance.getByRole("main")).toContainText("15 Sept 2026");
    await expect(finance.getByRole("region", { name: "Expense reconciliation" })).toContainText("Reconciled in September 2026", { timeout: 3_000 });
  });
});
