import { watchConsole } from "../fixtures";
import { expect, resourceStatus, signIn, test } from "./auth-fixtures";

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
