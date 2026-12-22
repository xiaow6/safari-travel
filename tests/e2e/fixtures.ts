import { test as base, expect, type Locator, type Page } from "@playwright/test";

/**
 * Shared fixtures for the browser regression suite.
 *
 * Selectors use roles, accessible names and visible copy, because the page
 * styling is being reworked in parallel. The few `data-testid`s used here
 * already exist in the components; nothing here depends on CSS classes or
 * DOM depth.
 */

type ConsoleProblem = { kind: string; text: string; url?: string };

/**
 * Known application defects that would otherwise fail every test. Each one has
 * its own `test.fail` in known-defects.spec.ts, which flips to a failure (and
 * so must be removed from this list) as soon as the defect is fixed.
 */
export const KNOWN_DEFECT_URLS: RegExp[] = [
  /\/favicon\.ico$/, // no app icon: real Chrome requests it on every load → 404 console error
];

export function isKnownDefect(problem: ConsoleProblem): boolean {
  return Boolean(problem.url && KNOWN_DEFECT_URLS.some((pattern) => pattern.test(new URL(problem.url!).pathname)));
}

/** Collects console errors, uncaught exceptions and hydration warnings for a page. */
export function watchConsole(page: Page): ConsoleProblem[] {
  const problems: ConsoleProblem[] = [];
  page.on("console", (msg) => {
    const text = msg.text();
    // Resource failures carry the URL in the message location, not the text.
    const url = /Failed to load resource/.test(text) ? msg.location().url : undefined;
    if (msg.type() === "error") problems.push({ kind: "console.error", text, url });
    else if (/hydrat/i.test(text)) problems.push({ kind: `console.${msg.type()}`, text });
  });
  page.on("pageerror", (error) => problems.push({ kind: "pageerror", text: String(error?.stack ?? error) }));
  return problems;
}

/** An HTTP error a test provokes on purpose: request path and status. */
export type Allowance = { path: RegExp; status: number };

export function resourceStatusOf(problem: ConsoleProblem): number | undefined {
  const match = /status of (\d{3})/.exec(problem.text);
  return match ? Number(match[1]) : undefined;
}

export function isAllowed(problem: ConsoleProblem, allowances: Allowance[]): boolean {
  if (!problem.url) return false;
  const status = resourceStatusOf(problem);
  const path = new URL(problem.url).pathname;
  return allowances.some((allowance) => allowance.status === status && allowance.path.test(path));
}

export const test = base.extend<{
  consoleProblems: ConsoleProblem[];
  /** Declare an HTTP error this test provokes on purpose (path of the request, status). */
  allowResourceError: (path: RegExp, status: number) => void;
  _allowances: Allowance[];
}>({
  _allowances: async ({}, use) => { await use([]); },
  allowResourceError: async ({ _allowances }, use) => {
    await use((path, status) => { _allowances.push({ path, status }); });
  },
  // Auto fixture: every test fails if the browser logged an error, an uncaught
  // exception, or any hydration warning (React 19 reports those as errors, but
  // a warning-level mismatch message is caught as well).
  consoleProblems: [async ({ page, _allowances }, use) => {
    const problems = watchConsole(page);
    await use(problems);
    expect(problems.filter((problem) => !isKnownDefect(problem) && !isAllowed(problem, _allowances)),
      "browser console must stay free of errors and hydration warnings").toEqual([]);
  }, { auto: true }],
});

export { expect };

/** Matches a rand amount however it is formatted: "R 29,860", "R29 860", "R 29 860". */
export function rand(amount: number): RegExp {
  const digits = String(amount);
  const groups: string[] = [];
  for (let end = digits.length; end > 0; end -= 3) groups.unshift(digits.slice(Math.max(0, end - 3), end));
  return new RegExp(`R\\s?${groups.join("[\\s,\\u00a0\\u202f]?")}(?!\\d)`);
}

/** Open the Hub and wait until React has hydrated the demo buttons. */
export async function openHub(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start guided demo" })).toBeEnabled();
}

/** Start one of the three demo flows from the Hub; returns the trip id from the URL. */
export async function startDemo(page: Page, action: "Start guided demo" | "Start self-service demo" | "Start two-step approval") {
  await openHub(page);
  await page.getByRole("button", { name: action }).click();
  await expect(page).toHaveURL(/#trip\/TRIP-\d+/);
  const id = decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
  await expect(tripProgress(page)).toBeVisible();
  return id;
}

/** The left, human-operated pane. The assistant rail repeats some buttons. */
export function humanPane(page: Page): Locator {
  return page.getByTestId("human-pane");
}

export function tripProgress(page: Page): Locator {
  return page.getByRole("navigation", { name: "Trip progress" });
}

/** The step marked aria-current="step" in the progress navigation. */
export function currentStep(page: Page): Locator {
  return tripProgress(page).locator('[aria-current="step"]');
}

export function approvalRoute(page: Page): Locator {
  return page.getByRole("region", { name: "Approval route" });
}

/** One reviewer row in the approval route, found by its exact role label. */
export function reviewerRow(page: Page, roleLabel: "Manager" | "Department head" | "CFO" | "Automatic policy check" | "Traveller"): Locator {
  return approvalRoute(page).getByRole("listitem").filter({ has: page.getByText(roleLabel, { exact: true }) });
}

/** Click an operation button in the human pane, by its visible label. */
export async function clickOp(page: Page, label: string) {
  const button = humanPane(page).getByRole("button", { name: label, exact: true });
  await expect(button).toBeEnabled();
  await button.click();
}

/**
 * Classify every flagged receipt as business. A claim can hold several flagged
 * receipts; each card leaves the list once it is resolved.
 */
export async function classifyAllBusiness(page: Page) {
  const pane = humanPane(page);
  const buttons = pane.getByRole("button", { name: "Business", exact: true });
  const proceed = pane.getByRole("button", { name: "Continue to VAT summary", exact: true });
  await expect(buttons.first()).toBeVisible();
  for (let remaining = await buttons.count(); remaining > 0; remaining -= 1) {
    await expect(buttons.first()).toBeEnabled();
    await buttons.first().click();
    await expect(buttons).toHaveCount(remaining - 1);
  }
  await expect(proceed).toBeEnabled();
}

/** Server view of the trip, for checks the page cannot express (payment absent). */
export async function fetchTrip(page: Page, id: string) {
  const response = await page.request.get(`/api/trips/${encodeURIComponent(id)}`);
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  return body.trip as {
    id: string;
    stage: string;
    status: string;
    paymentRecord?: { chargedZar: number };
    bookings: Array<{ kind: string; status?: string; reference?: string }>;
  };
}

/** The one-screen approval sheet of the trip page. */
/**
 * Round 10 (R3): a delivered booking closes by itself, so there is no "Mark as
 * complete" step any more. Waits for the open trip to reach done and checks
 * the old button is gone.
 */
export async function expectBookingDone(page: Page) {
  const id = decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
  await expect.poll(async () => (await fetchTrip(page, id)).stage, { timeout: 30_000 }).toBe("done");
  await expect(humanPane(page).getByRole("button", { name: "Mark as complete" })).toHaveCount(0);
}

export function approvalSheet(page: Page): Locator {
  return page.getByTestId("approval-sheet");
}

/**
 * Fails unless every locator is fully inside the viewport as the page first
 * shows it: measured before any click, so nothing has been scrolled into view.
 */
export async function expectInFirstScreen(page: Page, parts: Record<string, Locator>) {
  const viewport = page.viewportSize()!;
  expect(await page.evaluate(() => [window.scrollX, window.scrollY]), "window not scrolled").toEqual([0, 0]);
  for (const [name, locator] of Object.entries(parts)) {
    await expect(locator, name).toBeVisible();
    const box = (await locator.boundingBox())!;
    expect(box.y, `${name} top`).toBeGreaterThanOrEqual(0);
    expect(box.x, `${name} left`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${name} bottom (viewport ${viewport.height})`).toBeLessThanOrEqual(viewport.height);
    expect(box.x + box.width, `${name} right (viewport ${viewport.width})`).toBeLessThanOrEqual(viewport.width);
  }
}

/**
 * Prompt whose plan is outside policy: five travellers exceed the Tier 3 trip
 * cap once the origin is known. Since round 12 a count alone ("5 of my team")
 * leaves seats to be named and Submit disabled, so the four colleagues are
 * named; each full name is unique in the seeded organisation (Risk & Compliance).
 */
export const OVER_POLICY_COLLEAGUES = ["Refilwe Khoza", "Nomvula Ramaphosa", "Sibusiso Naidoo", "Mosa Dlamini"] as const;
export const OVER_POLICY_PROMPT = `Take me, ${OVER_POLICY_COLLEAGUES.slice(0, 3).join(", ")} and ${OVER_POLICY_COLLEAGUES[3]} to Cape Town from 2030-09-17 to 2030-09-19 for the FSCA review.`;

/** Plan the over-policy trip from the Hub box and answer the origin question. Returns the trip id. */
export async function planOverPolicyTrip(page: Page, hubButton = "AI Hub"): Promise<string> {
  if (hubButton) await page.getByRole("button", { name: hubButton, exact: true }).click();
  await page.getByRole("textbox", { name: "Describe your business trip" }).fill(OVER_POLICY_PROMPT);
  await page.getByRole("button", { name: "Plan my trip" }).click();
  await expect(page).toHaveURL(/#trip\/TRIP-\d+/);
  await page.getByRole("textbox", { name: "Your answer…" }).fill("Johannesburg");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(humanPane(page).getByRole("button", { name: "Submit for approval" })).toBeEnabled();
  return decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
}
