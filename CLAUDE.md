# Safiri AI · Engineering Notes

## Current baseline — 2026-09-15

Read `README.md`, `docs/DEMO.zh-CN.md` and `docs/INTEGRATIONS.zh-CN.md` first.
The working UI uses `/api/trips/start` and `/api/trips/:id/advance` through
`lib/pipeline/runner.ts`. Do not add another parallel state machine.

## Pure scripted demonstration

- `npm run demo` builds and starts the production server with
  `SAFIRI_AI_MODE=demo`, overriding shell and `.env.local` mode settings.
- `npm run dev:demo` runs the development server with the same mode lock.
- Business dates come from one calendar, chosen in
  `lib/pipeline/calendar.ts`: the fixed demo calendar (`getDemoDate()` /
  `getDemoNow()`, default `2026-09-15`, configurable via strictly validated
  `SAFIRI_DEMO_DATE`) under demonstration sign-in, and the real calendar
  under `SAFIRI_AUTH_MODE=required` (a pilot) or `SAFIRI_AI_MODE=live`.
  `SAFIRI_CALENDAR=demo|real` overrides it (not in live mode); `npm run demo`
  and the test suites lock it to `demo`.
- Scenario 03 is the guided presentation: five travellers to Cape Town,
  total ZAR 29,860. The Hub's example prompt uses the same fixture and price.
- `lib/pipeline/demo.ts` uses a bounded local parser, fixed tool sequences
  and DSL templates. Predefined business results repeat. Business times
  (decisions, settlement, submission, change requests, quotes, holds) come
  from the business clock in `lib/pipeline/clock.ts`: the demo calendar plus
  one second per audit entry when the demo calendar applies, the real clock
  otherwise; audited
  steps carry it as `payload.businessAt`. Audit entry timestamps, unique IDs
  and persistence metadata (`createdAt`/`updatedAt`) remain real.
- `getGLM()` returns null in demo. `GLMClient.chat()` independently blocks
  network calls unless the mode is explicitly live. `collect/sessions.ts`
  returns clearly identified fixed OCR data in demo, even with credentials.
- Normal data persists in `.local/safiri-demo.json`; tests must use memory
  or temporary files. Run one application process per data file.
- Persistence is a replaceable backend (`lib/db/backend.ts`): memory, JSON
  file, or Postgres when `DATABASE_URL` is set (opened in
  `instrumentation.ts`; schema via `npm run db:migrate`; single instance
  enforced by an advisory lock). See `docs/DATABASE.zh-CN.md`. A new DBState
  collection needs a migration and an `EXPECTED_SCHEMA_VERSION` bump.
- Fonts are bundled locally. Do not add a runtime or build-time font CDN
  dependency to the offline demonstration.

## Shared business architecture

`lib/pipeline/stages.ts` defines operations and transitions. The runner
applies local effects, validates stage contracts and preserves manual
approval gates. `lib/parser/dsl.ts` and the DSL renderer handle the same
StageOutput shape in demo and model modes.

Booking review routes share one runner: single = plan → approve; self-service
= plan → policy auto-pass → self-confirm; dual = plan → approve (department)
→ finance-approve (CFO). All required decisions must complete before
search/book/pay → distribute → done. `trip.approvalWorkflow` persists the
route and acting roles; old records without this field remain single approval.
New operation keys separate the second decision from the first, and clients
send expectedStage to reject stale actions. The UI explicitly labels demo
roles, not real authenticated role switching.
Expenses: match → resolve → vat-batch → post-gl → done.

`lib/agents/tools.ts` holds tool schemas and handlers. A future real service
integration must also replace duplicate local reservation/payment effects
in `lib/pipeline/runner.ts`; replacing one handler alone is insufficient.
See `docs/INTEGRATIONS.zh-CN.md` for exact integration boundaries.

The model path (`llm/glm.ts`, `agents/runner.ts`) is retained for explicit
live validation. Enabling the model does not enable real inventory,
booking, payments, tax filing, notification delivery or ERP posting.
Do not use credentials or contact external services for demo verification.

The earlier prototype paths (`lib/patterns`, `lib/agents/index.ts`, the
`/api/plan`, `/api/agents`, `/api/tasks`, `/api/patterns`, `/api/parser` and
`/api/approvals` routes, and their unused components) were removed on
2026-12-03; they remain in Git history. Approvals go only through
`/api/trips/:id/advance`. The UI's Product reference section is still a
design reference, not saved configuration.
`docs/AI-PRD.md` records historical intent, not completed functionality.

## Verification

Safe checks: `npm test` (typecheck, then `test:unit` for the DSL parser and
stage contracts, then `test:demo`) and `npm run demo` (build plus production
start).

Test files are picked by `scripts/run-tests.mjs`: a new `tests/*.test.ts`
runs under `test:demo` without editing `package.json`; pure-logic files are
listed there as unit tests.

`test:demo` exercises actual routes with a fake model credential, network
requests blocked, and model-call counters. It covers fixed replay, business
date stability, approval/booking/expenses, OCR,
exports and persistence. It does not modify ordinary demo data.

Historical `test:pipeline` / `test:roles` / `test:ai-additive` need a running
server, assume older manual transitions, and may load `.env.local` and call
the model. Do not run them as offline/demo acceptance. The browser
regression suite is `npm run test:e2e` (Playwright, demo and required-auth
projects; see `tests/e2e/README.md`); a new test file needs a row in
`tests/access-matrix.test.ts` when it comes with a new API route.
Existing prototype files with `@ts-nocheck` are not fully typed; production
builds no longer globally ignore TypeScript failures.
