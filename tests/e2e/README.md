# Browser regression suite (Playwright)

Real clicks in Chromium against a production build, fully offline, no model key.

```sh
npx playwright install chromium --no-shell   # once
npm run test:e2e
```

## Two projects, two servers

| Project | Mode | Port (env override) | Specs |
| --- | --- | --- | --- |
| `chromium` | `SAFIRI_AUTH_MODE=demo`, scripted demo | 3101 (`SAFIRI_E2E_PORT`) | `tests/e2e/*.spec.ts` |
| `required-auth` | `SAFIRI_AUTH_MODE=required`, real sign-in | 3111 (`SAFIRI_E2E_AUTH_PORT`) | `tests/e2e/auth/*.spec.ts` |

Both ports are only defaults. When another checkout runs the suite at the same time
(another worktree, a second session), give this run its own ports:

```sh
SAFIRI_E2E_PORT=3104 SAFIRI_E2E_AUTH_PORT=3114 npm run test:e2e
```

Neither server uses port 3000. Each run writes a new data file and receipt
directory in the system temp folder; `.local/safiri-demo.json` is never read
or written. Passwords for the required-sign-in accounts are generated per run
(`auth/prepare.ts`) and never stored; traces are off for that project.

Notifications: the required-auth server gets `SMTP_URL=smtp://…@127.0.0.1:9`
(a closed local port) and an allowlist with only the manager's address, so the
manager's mail is attempted and fails, the rest are "Not sent". Nothing leaves
the machine.

## Accounts (required-auth)

`auth/prepare-data.ts` seeds the example tenant and adds, in the temporary
file only: an administrator (a promoted generated employee), `assistant`
(Naledi, holding the CFO's on-behalf grant), `companion` (the first colleague
the guided Cape Town trip adds as a traveller), and `freshAdmin`, the first
administrator of a brand-new organisation made with the same functions as
`scripts/create-org.ts` and `scripts/create-admin.ts`. Specs that need that
organisation empty (`auth/first-run.spec.ts`) sort before the one that starts a
trip in it (`auth/known-defects.spec.ts`).

## Conventions

- Selectors are roles, labels and visible text; the few test ids are listed in
  the component code (`human-pane`, `signed-in-user`, `receipt-entry`,
  `hotel-caps-result`, `report-*`, `policy-at-submission`, `no-access`, …).
- Every page is watched: an unexpected console error fails the test. A test
  that provokes a refused request declares it with `allowResourceError`.
- Tests that change organisation settings (approval policy, hotel caps,
  expense rules) restore what they found in `finally`.
- Workers: 1. Both projects share one server each and one data file.
- Expense claims reach finance only once their owner submits them (round 9,
  D4): helpers that hand a claim to finance call `submitClaim`
  (`auth/receipt-helpers.ts`) or `guidedClaim(page, { submit: true })`
  (`demo-helpers.ts`) first.
- Round 10: a delivered booking closes by itself (R3), so helpers wait for
  `done` with `expectBookingDone` (`fixtures.ts`) instead of clicking "Mark as
  complete". A typed request waits for review (R1): `planTrip` clicks "Submit
  for approval" unless the trip still needs an answer, a policy reason, or is
  blocked; pass `{ submit: false }` to stop at plan.
- Round 12: a head count alone leaves seats "to be named" and Submit disabled,
  so prompts name travellers by full names that are unique in the seed
  (`OVER_POLICY_COLLEAGUES` in `fixtures.ts`). `auth/travellers.spec.ts` covers
  named, ambiguous and unnamed travellers and the Edit brief conversation;
  `auth/ops-pages.spec.ts` covers Who is travelling and Feedback.
- `auth/first-hour.spec.ts` is the pilot user's first hour by clicks (plain-words
  request, approval from the queue, My Trips, a KES receipt, finance after
  submission).

## Known defects

Application defects found by the suite are pinned with `test.fail()` in
`known-defects.spec.ts` (demo) and `auth/known-defects.spec.ts` (sign-in),
each with a one-line repro and the file believed responsible. When the app is
fixed Playwright reports "unexpectedly passed": drop the `test.fail()` and move
the test to the spec for its area, as was done for the over-policy reason box
(now in `policy-approval.spec.ts`).

## Not covered

- Expired quotes and "Refresh prices": the quote clock (`setProviderClock` in
  `lib/providers/index.ts`) is test-only and the e2e servers expose no way to
  move it past the 24 h validity; `auth/requote.spec.ts` covers the
  current-quote state only.
- The travel desk sheet has no traveller-identity block yet: `auth/travel-desk.spec.ts`
  clicks through the desk page and checks the identity route's access at its API.
- The pilot readiness page (`/#admin-readiness`) does not exist yet (pinned).
- Withdrawing a request: the trip page shows no working button yet (pinned in
  `auth/known-defects.spec.ts`); `auth/withdraw.spec.ts` sends the withdraw
  operation through the API and checks the approver's side by clicks.
- Real e-mail delivery, real suppliers, payments and model calls (none exist in
  this build).
- Visual regressions (no screenshot comparison) and browsers other than Chromium.
