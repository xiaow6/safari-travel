import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { isKnownDefect, watchConsole } from "../fixtures";
import { accounts, passwordFor, type Account, type AccountKey } from "./accounts";

/**
 * Fixtures for the required-sign-in suite (project "required-auth").
 *
 * Every sign-in goes through the real /login page. Each `signInAs` call opens
 * a separate browser context, so several people can be signed in at once
 * without sharing cookies. Every page — the default `page` and each signed-in
 * one — is watched, and the test fails if any browser console error remains
 * after removing:
 *  - known defects: the favicon 404 (as in the demo suite) and the 401 that
 *    the sign-in page's session probe logs (pinned in known-defects.spec.ts);
 *  - HTTP errors the test itself declared with `allowResourceError`, for
 *    tests whose point is a refused request (wrong password, 403, 404).
 *
 * Selectors use roles and visible copy; `signed-in-user` and `human-pane`
 * are existing test ids in the components.
 */

type ConsoleProblem = ReturnType<typeof watchConsole>[number];
type Allowance = { path: RegExp; status: number };

/**
 * Known defect (required mode): with nobody signed in, GET /api/auth/me
 * answers 401, so Chrome logs "Failed to load resource: 401" on every visit to
 * /login (and on / before the redirect).
 */
export const SESSION_PROBE_401: Allowance = { path: /^\/api\/auth\/me$/, status: 401 };

export function resourceStatus(problem: ConsoleProblem): number | undefined {
  const match = /status of (\d{3})/.exec(problem.text);
  return match ? Number(match[1]) : undefined;
}

export function matchesAllowance(problem: ConsoleProblem, allowance: Allowance): boolean {
  if (!problem.url || resourceStatus(problem) !== allowance.status) return false;
  return allowance.path.test(new URL(problem.url).pathname);
}

export const people = () => accounts();
export const fullName = (account: Account) => `${account.firstName} ${account.lastName}`;

/** Fill and submit the real sign-in form. */
export async function fillLogin(page: Page, email: string, password: string) {
  if (!/^https?:\/\/[^/]+\/login(?:[?#]|$)/.test(page.url())) await page.goto("/login");
  // The form renders only after the client has checked the session.
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/**
 * The sign-in form's alert. Next.js also renders an empty role="alert" route
 * announcer on every page, so match only an alert with text.
 */
export const loginAlert = (page: Page) => page.getByRole("alert").filter({ hasText: /\S/ });

/** Sign in through the login page and wait for the workspace to show the person. */
export async function signIn(page: Page, key: AccountKey): Promise<Account> {
  const account = people()[key];
  await fillLogin(page, account.email, passwordFor(key));
  await expect(page.getByTestId("signed-in-user")).toContainText(fullName(account));
  return account;
}

export function tripIdFromUrl(page: Page): string {
  return decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
}

export interface TripView {
  id: string; ownerId: string; stage: string; status: string; costCentreId?: string;
  sourceTripId?: string; travellerIds: string[]; pipeline: string;
  paymentRecord?: { chargedZar: number };
  approvals: Array<{ approverId: string; decision: string }>;
  bookings: Array<{ kind: string; reference?: string; status?: string }>;
}

/** Server view of a trip through this page's session. */
export async function getTrip(page: Page, id: string): Promise<TripView> {
  const response = await page.request.get(`/api/trips/${encodeURIComponent(id)}`);
  expect(response.status(), `GET /api/trips/${id}`).toBe(200);
  return (await response.json()).trip as TripView;
}

/** The Approvals queue row for one trip ("Review …" when it is yours to decide, "Open …" otherwise). */
export async function approvalsRow(page: Page, destination: string, id: string) {
  await page.getByRole("button", { name: "Approvals", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Approvals queue" })).toBeVisible();
  return page.getByRole("button", { name: new RegExp(`^(Review|Open) ${destination} ${id}$`) });
}

/** Start a trip from the Hub's free-text box; returns its id. */
export async function planTrip(page: Page, prompt: string): Promise<string> {
  await page.getByRole("button", { name: "AI Hub", exact: true }).click();
  await page.getByRole("textbox", { name: "Describe your business trip" }).fill(prompt);
  await page.getByRole("button", { name: "Plan my trip" }).click();
  await expect(page).toHaveURL(/#trip\/TRIP-\d+/);
  await expect(page.getByRole("navigation", { name: "Trip progress" })).toBeVisible();
  return tripIdFromUrl(page);
}

/** Start one of the Hub's demo tiles; with sign-in, the session user owns it. */
export async function startTile(page: Page, action: "Start guided demo" | "Start self-service demo" | "Start two-step approval"): Promise<string> {
  await page.getByRole("button", { name: "AI Hub", exact: true }).click();
  await page.getByRole("button", { name: action }).click();
  await expect(page).toHaveURL(/#trip\/TRIP-\d+/);
  await expect(page.getByRole("navigation", { name: "Trip progress" })).toBeVisible();
  return tripIdFromUrl(page);
}

export const DURBAN_PROMPT = "Fly me from Johannesburg to Durban on 2026-10-06, returning 2026-10-07, for a client meeting.";

export const test = base.extend<{
  /** Declare an HTTP error this test provokes on purpose (path of the request, status). */
  allowResourceError: (path: RegExp, status: number) => void;
  /** A new browser context signed in as this person through /login. */
  signInAs: (key: AccountKey) => Promise<Page>;
  /** A new, signed-out browser context (watched like the others). */
  newVisitor: () => Promise<Page>;
  _consoleGuard: { problems: ConsoleProblem[][]; allowances: Allowance[]; contexts: BrowserContext[] };
}>({
  _consoleGuard: [async ({ page }, use) => {
    const guard = { problems: [watchConsole(page)], allowances: [SESSION_PROBE_401], contexts: [] as BrowserContext[] };
    await use(guard);
    for (const context of guard.contexts) await context.close();
    const unexpected = guard.problems.flat().filter((problem) =>
      !isKnownDefect(problem) && !guard.allowances.some((allowance) => matchesAllowance(problem, allowance)));
    expect(unexpected, "browser console must stay free of unexpected errors").toEqual([]);
  }, { auto: true }],

  allowResourceError: async ({ _consoleGuard }, use) => {
    await use((path, status) => { _consoleGuard.allowances.push({ path, status }); });
  },

  newVisitor: async ({ browser, baseURL, _consoleGuard }, use) => {
    await use(async () => {
      const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
      _consoleGuard.contexts.push(context);
      const page = await context.newPage();
      _consoleGuard.problems.push(watchConsole(page));
      return page;
    });
  },

  signInAs: async ({ newVisitor }, use) => {
    await use(async (key) => {
      const page = await newVisitor();
      await signIn(page, key);
      return page;
    });
  },
});

export { expect };
