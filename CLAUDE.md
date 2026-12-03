# Safiri AI · Engineering Notes

## Current baseline — 2026-09-15

Read `README.md`, `docs/DEMO.zh-CN.md` and `docs/INTEGRATIONS.zh-CN.md` first.
The working UI uses `/api/trips/start` and `/api/trips/:id/advance` through
`lib/pipeline/runner.ts`. Do not add another parallel state machine.

## Pure scripted demonstration

- `npm run demo` builds and starts the production server with
  `SAFIRI_AI_MODE=demo`, overriding shell and `.env.local` mode settings.
- `npm run dev:demo` runs the development server with the same mode lock.
- `getDemoDate()` / `getDemoNow()` use a fixed business calendar, default
  `2026-09-15`, configurable via strictly validated `SAFIRI_DEMO_DATE`.
- Scenario 03 is the guided presentation: five travellers to Cape Town,
  total ZAR 29,860. The Hub's example prompt uses the same fixture and price.
- `lib/pipeline/demo.ts` uses a bounded local parser, fixed tool sequences
  and DSL templates. Predefined business results repeat; audit timestamps,
  unique IDs and local persisted history remain real.
- `getGLM()` returns null in demo. `GLMClient.chat()` independently blocks
  network calls unless the mode is explicitly live. `collect/sessions.ts`
  returns clearly identified fixed OCR data in demo, even with credentials.
- Normal data persists in `.local/safiri-demo.json`; tests must use memory
  or temporary files. Run one application process per data file.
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

`lib/patterns`, parts of `lib/agents/index.ts`, legacy `/api/plan`, and the
UI's Product reference section are older prototype paths. Demo agent
routes give a local explanation rather than requiring model credentials.
`docs/AI-PRD.md` records historical intent, not completed functionality.

## Verification

Safe checks: `npm run typecheck`, `npm run test:unit`,
`node --import tsx --test tests/contract.test.ts`, `npm run test:demo`,
and `npm run demo` (build plus production start).

`test:demo` exercises actual routes with a fake model credential, network
requests blocked, and model-call counters. It covers fixed replay, business
date stability, approval/booking/expenses, legacy agent entry points, OCR,
exports and persistence. It does not modify ordinary demo data.

Historical `test:pipeline` / `test:roles` assume older manual transitions;
some legacy suites load `.env.local` and call the model. Do not run them
as offline/demo acceptance. `test:ui` is HTTP/SSR smoke, not browser actions.
Existing prototype files with `@ts-nocheck` are not fully typed; production
builds no longer globally ignore TypeScript failures.
