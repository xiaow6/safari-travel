import { test as base } from "@playwright/test";
import { expect, openHub, watchConsole } from "./fixtures";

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
