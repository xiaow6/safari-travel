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

## Conventions

- Selectors are roles, labels and visible text; the few test ids are listed in
  the component code (`human-pane`, `signed-in-user`, `receipt-entry`,
  `hotel-caps-result`, `report-*`, `policy-at-submission`, `no-access`, …).
- Every page is watched: an unexpected console error fails the test. A test
  that provokes a refused request declares it with `allowResourceError`.
- Tests that change organisation settings (approval policy, hotel caps,
  expense rules) restore what they found in `finally`.
- Workers: 1. Both projects share one server each and one data file.

## Known defects

Application defects found by the suite are pinned with `test.fail()` in
`known-defects.spec.ts` (demo) and `auth/known-defects.spec.ts` (sign-in),
each with a one-line repro and the file believed responsible. When the app is
fixed Playwright reports "unexpectedly passed": drop the `test.fail()` and move
the test to the spec for its area, as was done for the over-policy reason box
(now in `policy-approval.spec.ts`).

## Not covered

- Real e-mail delivery, real suppliers, payments and model calls (none exist in
  this build).
- Visual regressions (no screenshot comparison) and browsers other than Chromium.
