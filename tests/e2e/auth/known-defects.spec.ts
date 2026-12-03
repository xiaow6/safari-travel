import { watchConsole } from "../fixtures";
import { expect, resourceStatus, signIn, test } from "./auth-fixtures";

/**
 * Application defects specific to required sign-in. Application code is out
 * of scope for the test work, so each is pinned with `test.fail`: the test
 * states the correct behaviour and is expected to fail today. When the app is
 * fixed, Playwright reports "unexpectedly passed" — then drop `test.fail` (and,
 * for the session probe, SESSION_PROBE_401 in auth-fixtures.ts).
 * The authorisation gaps found at the API are in api-access.spec.ts.
 */

test("a setup link opens a page where the person can choose a password", async ({ page, newVisitor, allowResourceError }) => {
  // Repro: SAFIRI_AUTH_MODE=required, sign in as an administrator,
  // POST /api/admin/users/{id}/invite → { path: "/set-password#token=…" }.
  // Opening that address answers 404: app/set-password/page.tsx does not
  // exist, so a person cannot use the link they are given; only a direct
  // POST /api/auth/set-password works.
  test.fail();
  allowResourceError(/^\/set-password$/, 404);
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
  // Repro: SAFIRI_AUTH_MODE=required, signed out, open /login in desktop
  // Chrome → DevTools Console: "Failed to load resource: the server responded
  // with a status of 401" for /api/auth/me. The page probes the session on
  // every load and the probe answers 401 when nobody is signed in (it could
  // answer 200 with user: null), so every visit to the sign-in page logs an
  // error. Allowed globally in auth-fixtures.ts until fixed.
  test.fail();
  const visitor = await newVisitor();
  const problems = watchConsole(visitor);
  await visitor.goto("/login");
  await expect(visitor.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(problems.filter((problem) => resourceStatus(problem) === 401)).toEqual([]);
});
