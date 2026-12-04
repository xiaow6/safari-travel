import { expect, fillLogin, fullName, loginAlert, people, signIn, test } from "./auth-fixtures";
import { passwordFor, wrongPassword } from "./accounts";

/**
 * Real sign-in (SAFIRI_AUTH_MODE=required): the gate, failures, throttling,
 * sign-out, and the workspace chrome a signed-in person sees.
 */

test.describe("sign-in gate", () => {
  test("a signed-out visit to the workspace goes to /login", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.getByLabel("Work email")).toBeVisible();
    // No workspace content leaks before sign-in.
    await expect(page.getByTestId("signed-in-user")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Trip progress" })).toHaveCount(0);
  });

  test("a wrong password and an unknown account get the same message", async ({ page, allowResourceError }) => {
    allowResourceError(/^\/api\/auth\/login$/, 401);
    const employee = people().employee;

    await fillLogin(page, employee.email, wrongPassword());
    const alert = loginAlert(page).filter({ hasText: "Invalid email or password." });
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Check the email and password, then try again.");
    const wrongPasswordText = await alert.innerText();
    await expect(page).toHaveURL(/\/login$/);

    await fillLogin(page, `nobody.${Date.now()}@sb.co.za`, wrongPassword());
    await expect(alert).toBeVisible();
    expect(await alert.innerText()).toBe(wrongPasswordText);
    await expect(page.getByTestId("signed-in-user")).toHaveCount(0);
  });

  test("repeated failures for one account are throttled, even with the right password", async ({ page, allowResourceError }) => {
    allowResourceError(/^\/api\/auth\/login$/, 401);
    allowResourceError(/^\/api\/auth\/login$/, 429);
    // A dedicated account: the lock lasts 15 minutes and must not affect other tests.
    const lockout = people().lockout;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await fillLogin(page, lockout.email, wrongPassword());
      await expect(loginAlert(page)).toContainText("Invalid email or password.");
    }

    await fillLogin(page, lockout.email, passwordFor("lockout"));
    const alert = loginAlert(page);
    await expect(alert).toContainText("Too many sign-in attempts.");
    await expect(alert).toContainText(/You can try again in \d+ (minutes|seconds?)\./);
    await expect(page.getByRole("button", { name: /^Try again in / })).toBeDisabled();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId("signed-in-user")).toHaveCount(0);
  });

  test("sign-out returns to /login and the old session no longer works", async ({ page, playwright, baseURL }) => {
    await signIn(page, "employee");
    const cookie = (await page.context().cookies()).find((candidate) => candidate.name === "safiri_session");
    expect(cookie?.httpOnly).toBe(true);
    expect((await page.request.get("/api/auth/me")).status()).toBe(200);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

    // Replaying the old cookie value from a separate client is refused.
    const replay = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { cookie: `safiri_session=${cookie!.value}` } });
    expect(await (await replay.get("/api/auth/me")).json()).toMatchObject({ user: null });
    expect((await replay.get("/api/trips")).status()).toBe(401);
    await replay.dispose();

    // And the browser itself is signed out: the workspace sends it back.
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe("workspace chrome with sign-in", () => {
  test("no demo role hints or 'Scripted demo' notice; the sidebar shows the signed-in person", async ({ page }) => {
    const employee = await signIn(page, "employee");
    const sidebar = page.getByRole("complementary", { name: "Main navigation" });
    await expect(page.getByTestId("signed-in-user")).toContainText(fullName(employee));
    await expect(page.getByTestId("signed-in-user")).toContainText("Director · Risk & Compliance");
    await expect(sidebar.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(sidebar).toContainText("Inventory, bookings and payments are simulated.");
    await expect(page.getByText("Scripted demo")).toHaveCount(0);
    await expect(page.getByText(`Signed in as ${fullName(employee)}`)).toBeVisible();

    // On a trip: no "Demo role for this decision" switcher; the decision belongs to the reviewer.
    await page.getByRole("button", { name: "Start guided demo" }).click();
    await expect(page.getByRole("navigation", { name: "Trip progress" })).toBeVisible();
    await expect(page.getByTestId("acting-reviewer")).toHaveCount(0);
    await expect(page.getByText(/Demo role for this decision/)).toHaveCount(0);
    await expect(page.getByText("Scripted demo")).toHaveCount(0);

    // Another person sees their own name, not the demo presenter's.
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    const finance = await signIn(page, "finance");
    await expect(page.getByTestId("signed-in-user")).toContainText(fullName(finance));
    await expect(page.getByTestId("signed-in-user")).not.toContainText(fullName(employee));
  });
});
